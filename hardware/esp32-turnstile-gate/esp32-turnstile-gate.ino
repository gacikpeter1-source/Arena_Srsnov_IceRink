// ESP32 turnstile-gate controller — two independent ways to trigger the
// same servo-driven gate:
//   1. PRIMARY: a GM65 barcode/QR module wired to the ESP32's own UART2
//      reads a customer's ticket QR directly at the turnstile and the
//      scanned text is forwarded to the gateScanCheckIn Cloud Function
//      (functions/src/gate.ts), which does the real validation itself
//      (no human involved at all).
//   2. FALLBACK: the existing phone-camera flow on QrScanPage.tsx, for
//      when the turnstile hardware is down — a staff member scans with
//      their own phone, the web app marks the ticket checked in AND
//      writes a trigger doc gateStatus (also in gate.ts) polls for, so
//      the SAME physical gate still opens from a phone-confirmed scan.
// Both paths run every loop() iteration, independent of each other.
//
// A small SPI OLED shows live status (WiFi connected / QR read / approved
// / rejected) — added specifically so this is debuggable once mounted at
// the real turnstile and running off a wall adapter with no PC/Serial
// Monitor attached at all.
//
// See README.md in this same folder for wiring (servo, LED, GM65, OLED)
// and setup instructions.
//
// Network: WiFi OR wired Ethernet (W5500), auto-selected — no need to
// flash a different build for either. At boot, and then re-checked every
// LINK_CHECK_INTERVAL_MS while running, the firmware asks the W5500 chip
// itself whether a LAN cable is actually plugged into a live
// switch/router (Ethernet.linkStatus()) — no guessing, no timeout-based
// heuristic. If a cable is present, it requests a DHCP lease and uses
// that; if not (or the cable gets pulled later), it falls back to WiFi.
// If a cable gets plugged in later while running on WiFi, it switches
// over to it on the next periodic check. See tryStartEthernet()/
// checkNetworkHealth() below.
//
// Required Arduino IDE libraries (Library Manager):
//   - "ESP32Servo" by Kevin Harrington / John K. Bennett
//   - "Adafruit SH110X" (pulls in "Adafruit GFX Library" as a dependency —
//     accept installing it too when prompted). Most cheap 7-pin SPI OLEDs
//     bigger than 0.96" (1.3"/1.5", ~3.5cm wide) are driven by an SH1106
//     controller, not SSD1306, despite looking identical and having the
//     same GND/VCC/SCK/SDA/RES/DC/CS pinout — a real unit's screen stayed
//     completely black with correctly verified wiring and no reported
//     error (SPI has no handshake, so a wrong-driver `begin()` call still
//     "succeeds") until this was swapped in. Uses the library's SOFTWARE
//     SPI constructor (plain bit-banged digitalWrite on whichever GPIOs,
//     no SPIClass/hardware-SPI peripheral involved) rather than hardware
//     SPI — confirmed working against this exact SH1106 display on a
//     separate project; hardware SPI's own constructor is a plausible
//     second thing to try if a future unit still stays black with this.
//   - "Ethernet" by Arduino (the official library — supports W5100/W5200/
//     W5500, not just the older W5100-only boards the name might suggest).
//   - "SSLClient" by OPEnSLab-OSU — the Ethernet library's own
//     EthernetClient has no TLS at all, and Cloud Functions only answer
//     HTTPS. UNLIKE WiFiClientSecure.setInsecure(), this library has NO
//     "skip verification" switch at all — it always validates the
//     server's certificate against a trust-anchor file you generate once
//     per deployment. See README.md "Generating trust_anchors.h" for the
//     one-time step — the sketch will not compile without that file
//     present (trust_anchors.h, defining TAs[]/TAs_NUM) sitting next to
//     this .ino.
// Everything else (WiFi, HTTPClient, WiFiClientSecure, HardwareSerial, SPI)
// ships with the "esp32" board package itself.

#include <WiFi.h>
#include <WiFiClientSecure.h>
#include <HTTPClient.h>
#include <ESP32Servo.h>
#include <SPI.h>
#include <Ethernet.h>
#include <SSLClient.h>
#include "trust_anchors.h"  // generated once per deployment — see README.md
#include <Adafruit_GFX.h>
#include <Adafruit_SH110X.h>

// ---- Fill these in ----
const char* WIFI_SSID = "YOUR_WIFI_NAME";
const char* WIFI_PASSWORD = "YOUR_WIFI_PASSWORD";
// clubId is the same Firestore clubs/{id} doc id this club's whole app
// already uses — visible in the Firebase console under the `clubs`
// collection (it's the document's own name, not a field inside it).
const char* CLUB_ID = "arena-srsnov";
// From the Firebase console (Functions) or the `firebase deploy` output —
// looks like https://REGION-PROJECT_ID.cloudfunctions.net/FUNCTION_NAME
const char* GATE_STATUS_BASE_URL = "https://us-central1-arena-srsnov-reservation.cloudfunctions.net/gateStatus";
const char* GATE_SCAN_CHECKIN_BASE_URL = "https://us-central1-arena-srsnov-reservation.cloudfunctions.net/gateScanCheckIn";

// ---- Pins (see README.md for the matching breadboard wiring) ----
const int SERVO_PIN = 13;        // signal wire to the servo (orange/white)
const int STATUS_LED_PIN = 12;   // through a resistor to GND
// Deliberately NOT GPIO16/17: on an ESP32-WROVER module (the variant with
// built-in PSRAM), those two pins are wired internally to the PSRAM chip
// and aren't available as general-purpose UART pins at all — connecting
// anything there can silently receive zero bytes no matter how correctly
// it's wired, which is exactly the symptom a real build hit (GM65 beeped
// on every scan, but literally nothing ever arrived on UART2). GPIO18/19
// have no such conflict on any common ESP32 dev board.
const int GM65_RX_PIN = 18;      // ESP32 RX2 <- GM65 TX
const int GM65_TX_PIN = 19;      // ESP32 TX2 -> GM65 RX
const long GM65_BAUD_RATE = 9600;  // GM65's own default — see README if yours differs

// ---- OLED (SPI) — pins chosen to avoid every pin already used above.
// Standard 7-pin SPI OLED module labeling: GND, VCC, D0/SCK/CLK, D1/MOSI/
// DIN, RES/RST, DC, CS. If your module has only 6 pins (no CS — tied to
// GND internally), just leave OLED_CS_PIN's wire disconnected; the
// firmware still works, it only ever drives that pin, nothing reads it.
const int OLED_SCLK_PIN = 14;   // OLED D0 / SCK / CLK
const int OLED_MOSI_PIN = 27;   // OLED D1 / MOSI / DIN / SDA
const int OLED_DC_PIN = 25;     // OLED DC
const int OLED_RST_PIN = 33;    // OLED RES / RST
const int OLED_CS_PIN = 26;     // OLED CS (leave unconnected if your module has none)
const int OLED_WIDTH = 128;
const int OLED_HEIGHT = 64;

// ---- Ethernet (W5500 Lite, SPI) — see README.md for the physical wiring.
// Chosen to avoid every pin already used above (servo, LED, GM65, OLED).
const int ETH_CS_PIN = 22;
const int ETH_SCLK_PIN = 23;
const int ETH_MISO_PIN = 34;
const int ETH_MOSI_PIN = 21;
const int ETH_RST_PIN = 4;
// SSLClient needs an analog pin to pull noise from for seeding its random
// number generator — must be left genuinely unconnected (floating), which
// GPIO35 already is in this design (it was only ever optional/unused as
// the W5500's INT line, never actually wired — see README.md).
const int ETH_RAND_PIN = 35;
// Locally-administered MAC address (the 0x02 high bit marks it as "not a
// real manufacturer address", which is exactly what we want for a
// made-up one) — fine as-is for a single device. If more than one of
// these turnstile units ever goes on the SAME network, change the last
// byte on each unit so they don't collide on the DHCP server/router.
byte ethMac[] = {0x02, 0xA1, 0xB2, 0xC3, 0xD4, 0x01};
const unsigned long LINK_CHECK_INTERVAL_MS = 5000;  // how often to notice a cable plugged/unplugged

// ---- Behaviour ----
const int CLOSED_ANGLE = 0;      // degrees — turnstile arm locked/blocking
const int OPEN_ANGLE = 90;       // degrees — turnstile arm released
const unsigned long OPEN_DURATION_MS = 4000;   // how long the arm stays released
const unsigned long POLL_INTERVAL_MS = 1000;   // how often to check the phone-fallback trigger
const unsigned long REJECT_DISPLAY_MS = 2000;  // how long the OLED shows a rejection before returning to idle

Servo turnstileServo;
HardwareSerial gm65(2);  // UART2
// Software SPI (bit-banged, no SPIClass/hardware-SPI peripheral) — see the
// file's own top comment for why this constructor was chosen over hardware
// SPI. Argument order here is (width, height, mosi, sclk, dc, rst, cs).
Adafruit_SH1106G display(OLED_WIDTH, OLED_HEIGHT, OLED_MOSI_PIN, OLED_SCLK_PIN, OLED_DC_PIN, OLED_RST_PIN, OLED_CS_PIN);

String gm65Buffer = "";
unsigned long lastPollMs = 0;
unsigned long lastLinkCheckMs = 0;
bool usingEthernet = false;      // true = currently talking over the W5500, false = WiFi
bool ethernetHwReady = false;    // SPI.begin()+Ethernet.init() done — independent of link/DHCP
int consecutiveLinkOffReadings = 0;
// A single flaky linkStatus() read (loose SPI wiring, a marginal cable)
// shouldn't be enough to tear down a working LAN connection and force a
// full WiFi reconnect — require this many consecutive LINK_CHECK_INTERVAL_MS-
// apart LinkOFF readings (~10s total) before actually falling back.
const int LINK_OFF_CONFIRM_READINGS = 2;
// How long setup() waits for the W5500's physical link to finish
// auto-negotiating before giving up and falling back to WiFi — see
// tryStartEthernet()'s own comment on why only the boot path needs this.
const unsigned long BOOT_LINK_WAIT_MS = 3000;

// Every on-screen status is exactly two short lines — this is the one
// place that ever writes to the OLED, so every message in the whole
// sketch goes through here and stays visually consistent.
void showStatus(const String& line1, const String& line2) {
  display.clearDisplay();
  display.setTextSize(1);
  display.setTextColor(SH110X_WHITE);
  display.setCursor(0, 0);
  display.println(line1);
  display.setCursor(0, 16);
  display.println(line2);
  display.display();
}

void showIdle() {
  showStatus("Pripravene", "Naskenujte listok");
}

void connectWifi() {
  showStatus("Pripajam sa", "na WiFi...");
  WiFi.mode(WIFI_STA);
  WiFi.begin(WIFI_SSID, WIFI_PASSWORD);
  Serial.print("Connecting to WiFi");
  while (WiFi.status() != WL_CONNECTED) {
    delay(300);
    digitalWrite(STATUS_LED_PIN, !digitalRead(STATUS_LED_PIN));  // blink while connecting
    Serial.print(".");
  }
  Serial.println(" connected, IP: " + WiFi.localIP().toString());
  digitalWrite(STATUS_LED_PIN, LOW);
  showStatus("WiFi pripojene", WiFi.localIP().toString());
  delay(1500);
  showIdle();
}

// One-time reset + SPI/chip init for the W5500 — safe to call more than
// once (guarded by ethernetHwReady), separate from tryStartEthernet()
// below so the periodic re-check doesn't repeat the reset pulse/delay.
void initEthernetHardware() {
  if (ethernetHwReady) return;
  pinMode(ETH_RST_PIN, OUTPUT);
  digitalWrite(ETH_RST_PIN, LOW);
  delay(50);
  digitalWrite(ETH_RST_PIN, HIGH);
  delay(200);
  SPI.begin(ETH_SCLK_PIN, ETH_MISO_PIN, ETH_MOSI_PIN, ETH_CS_PIN);
  Ethernet.init(ETH_CS_PIN);
  ethernetHwReady = true;
}

// Asks the W5500 chip itself whether a cable is plugged into a live
// switch/router (no guessing), and if so requests a DHCP lease. Returns
// true only once we actually have a usable IP — safe to call repeatedly
// (e.g. from the periodic health check) since it's a cheap no-op whenever
// there's no cable.
// waitForLink: only passed true at boot (see setup() below) — a freshly
// reset W5500/freshly plugged cable can take a second or two to finish
// auto-negotiating its physical link, so checking exactly once
// immediately at power-on can wrongly read LinkOFF on a cable that's
// actually fine. The periodic re-check from checkNetworkHealth() doesn't
// need this (link state has long since settled by then), so it keeps
// calling this with the default false — no extra blocking on every 5s tick.
bool tryStartEthernet(bool waitForLink = false) {
  initEthernetHardware();
  if (waitForLink) {
    unsigned long waitStart = millis();
    while (millis() - waitStart < BOOT_LINK_WAIT_MS && Ethernet.linkStatus() == LinkOFF) {
      delay(100);
    }
  }
  if (Ethernet.linkStatus() == LinkOFF) {
    return false;
  }
  Serial.println("LAN kabel zistovany, ziadam o DHCP adresu...");
  if (Ethernet.begin(ethMac) == 0) {
    Serial.println("LAN: DHCP zlyhalo");
    return false;
  }
  Serial.print("LAN pripojene, IP: ");
  Serial.println(Ethernet.localIP());
  return true;
}

void setup() {
  Serial.begin(115200);
  gm65.begin(GM65_BAUD_RATE, SERIAL_8N1, GM65_RX_PIN, GM65_TX_PIN);
  pinMode(STATUS_LED_PIN, OUTPUT);
  digitalWrite(STATUS_LED_PIN, LOW);

  if (!display.begin(0, true)) {
    Serial.println("OLED init failed — check wiring");
  }
  display.setRotation(0);
  showStatus("Startujem...", "");

  // Standard hobby servos expect a 50Hz signal with a 1000-2000us pulse
  // width — these are the library defaults ESP32Servo's attach() uses
  // when called with just a pin, no need to override them here.
  turnstileServo.attach(SERVO_PIN);
  turnstileServo.write(CLOSED_ANGLE);

  showStatus("Hladam", "LAN kabel...");
  if (tryStartEthernet(true)) {
    usingEthernet = true;
    showStatus("LAN pripojene", Ethernet.localIP().toString());
    delay(1500);
    showIdle();
  } else {
    usingEthernet = false;
    connectWifi();
  }
}

void openGateOnce() {
  Serial.println("Trigger received — opening gate");
  digitalWrite(STATUS_LED_PIN, HIGH);
  turnstileServo.write(OPEN_ANGLE);
  delay(OPEN_DURATION_MS);
  turnstileServo.write(CLOSED_ANGLE);
  digitalWrite(STATUS_LED_PIN, LOW);
  showIdle();
}

// Percent-encodes a string for safe embedding as one query-parameter VALUE
// inside another URL — the GM65 hands us a whole URL (full of /, :, ?, =)
// that would otherwise break the outer gateScanCheckIn request's own query
// string if pasted in raw. No external library needed for this, just the
// standard reserved-character rule.
String urlEncode(const String& value) {
  String encoded = "";
  char buf[4];
  for (size_t i = 0; i < value.length(); i++) {
    char c = value.charAt(i);
    if (isalnum((unsigned char)c) || c == '-' || c == '_' || c == '.' || c == '~') {
      encoded += c;
    } else {
      snprintf(buf, sizeof(buf), "%%%02X", (unsigned char)c);
      encoded += buf;
    }
  }
  return encoded;
}

// Splits an https:// URL into its host and path+query, for the raw-socket
// GET below — SSLClient (and the plain Arduino "Ethernet" library's
// EthernetClient underneath it) doesn't extend ESP32 core 3.x's own
// NetworkClient base class, which HTTPClient::begin() now requires; there
// is no version of either library that fixes this, since the mismatch is
// on the ESP32 core side. So the Ethernet path talks HTTP directly instead
// of going through HTTPClient at all (the WiFi path below is unaffected —
// WiFiClientSecure already extends NetworkClient on this core).
bool splitHttpsUrl(const String& url, String& host, String& path) {
  int schemeEnd = url.indexOf("://");
  if (schemeEnd < 0) return false;
  int hostStart = schemeEnd + 3;
  int pathStart = url.indexOf('/', hostStart);
  if (pathStart < 0) {
    host = url.substring(hostStart);
    path = "/";
  } else {
    host = url.substring(hostStart, pathStart);
    path = url.substring(pathStart);
  }
  return true;
}

// Raw HTTPS GET over SSLClient, used only for the Ethernet path (see
// splitHttpsUrl's comment above for why). Handles both ways the server
// might frame the response body — Content-Length or chunked
// transfer-encoding — rather than assuming one, since getting this wrong
// could misread "0" as "1" and wrongly open the gate.
bool httpsGetReturnsOneEthernet(const String& url) {
  String host, path;
  if (!splitHttpsUrl(url, host, path)) {
    Serial.println("LAN: neplatna URL");
    return false;
  }

  // SSL_NONE silences SSLClient's own internal Serial logging — the
  // "Cannot operate on a closed SSL connection"/"Socket was dropped
  // unexpectedly" lines it prints at the default SSL_WARN level are just
  // noise here: expected once the server closes the connection after
  // sending its response (we asked for "Connection: close" above), not a
  // real problem. Real failures are still reported via this function's
  // own Serial.println() calls.
  EthernetClient rawClient;
  SSLClient client(rawClient, TAs, (size_t)TAs_NUM, ETH_RAND_PIN, 1, SSLClient::SSL_NONE);
  if (!client.connect(host.c_str(), 443)) {
    Serial.println("LAN: SSL connect zlyhal");
    return false;
  }

  client.print(String("GET ") + path + " HTTP/1.1\r\n");
  client.print(String("Host: ") + host + "\r\n");
  client.print("Connection: close\r\n");
  client.print("\r\n");

  // These responses are always a tiny "0"/"1" body — nothing here should
  // ever take long on a healthy connection, hence the generous-but-bounded
  // timeout rather than waiting forever on a stalled socket.
  String response = "";
  unsigned long start = millis();
  const unsigned long TIMEOUT_MS = 5000;
  while (millis() - start < TIMEOUT_MS) {
    while (client.available()) {
      response += (char)client.read();
    }
    // Stop as soon as the connection is gone — any bytes the server sent
    // before closing have already been drained by the available()/read()
    // loop just above; calling available() again on an already-closed
    // connection serves no purpose (the server won't send more).
    if (!client.connected()) break;
    delay(5);
  }
  client.stop();

  int headerEnd = response.indexOf("\r\n\r\n");
  if (headerEnd < 0) {
    Serial.println("LAN: neplatna HTTP odpoved (ziadne hlavicky)");
    return false;
  }
  String headers = response.substring(0, headerEnd);
  String headersLower = headers;
  headersLower.toLowerCase();
  String rest = response.substring(headerEnd + 4);

  String body;
  int clIdx = headersLower.indexOf("\r\ncontent-length:");
  if (clIdx >= 0) {
    int valStart = headers.indexOf(':', clIdx) + 1;
    int valEnd = headers.indexOf('\r', valStart);
    long len = headers.substring(valStart, valEnd).toInt();
    body = rest.substring(0, len);
  } else if (headersLower.indexOf("chunked") >= 0) {
    // Minimal chunked-transfer-encoding decode: each chunk is a hex size
    // line, that many raw bytes, a trailing \r\n, repeated until a
    // zero-size chunk ends the stream.
    int pos = 0;
    while (pos < (int)rest.length()) {
      int lineEnd = rest.indexOf("\r\n", pos);
      if (lineEnd < 0) break;
      long chunkSize = strtol(rest.substring(pos, lineEnd).c_str(), nullptr, 16);
      if (chunkSize <= 0) break;
      int dataStart = lineEnd + 2;
      body += rest.substring(dataStart, dataStart + chunkSize);
      pos = dataStart + chunkSize + 2;  // skip the chunk's own trailing \r\n
    }
  } else {
    // Neither header present — whatever arrived before the connection
    // closed IS the whole body (plain HTTP/1.0-style framing).
    body = rest;
  }

  body.trim();
  return body == "1";
}

// SSLClient's own TLS handshake needs several KB of stack — more than
// safely fits in the main Arduino loop() task once this sketch's own
// other state (OLED, servo, GM65, WiFi) is also on that same stack.
// Confirmed on real hardware: "Guru Meditation Error ... Stack canary
// watchpoint triggered (loopTask)" at the exact moment of the first LAN
// HTTPS request. Fix: run the whole SSLClient GET on its own dedicated
// FreeRTOS task with a generously large stack, rather than trying to
// tune loop()'s own stack size (which varies by ESP32 Arduino core
// version) — loop() just blocks (via the small delay loop below) until
// the task finishes, so nothing about the calling code's structure
// needs to change.
struct EthernetRequestParams {
  String url;
  bool result;
  volatile bool done;
};

void ethernetRequestTask(void* pvParameters) {
  EthernetRequestParams* params = (EthernetRequestParams*)pvParameters;
  params->result = httpsGetReturnsOneEthernet(params->url);
  params->done = true;
  vTaskDelete(nullptr);
}

bool httpsGetReturnsOneEthernetOnOwnStack(const String& url) {
  EthernetRequestParams params;
  params.url = url;
  params.result = false;
  params.done = false;
  xTaskCreate(ethernetRequestTask, "ethReq", 16384, &params, 1, nullptr);
  while (!params.done) {
    delay(10);
  }
  return params.result;
}

// Shared by both trigger paths below. Dispatches on usingEthernet. The
// WiFi path keeps the original "don't verify the server certificate"
// trade-off (setInsecure()) — the Ethernet path can't make that same
// trade-off at all: SSLClient has no equivalent switch, so it always
// validates the server certificate against TAs[]/TAs_NUM (from
// trust_anchors.h, generated once per deployment — see README.md).
bool httpGetReturnsOne(const String& url) {
  if (usingEthernet) {
    if (Ethernet.linkStatus() == LinkOFF) {
      Serial.println("LAN kabel odpojeny, request preskoceny");
      return false;
    }
    // A false here means either a genuine comms problem (already logged
    // with a specific reason inside httpsGetReturnsOneEthernet above) or
    // an ordinary rejection (invalid/used ticket, no fresh trigger) —
    // same "nothing extra to log for a normal reject" behavior the WiFi
    // path below already has; the caller (checkInScannedTicket) prints
    // its own "Scan rejected" message either way.
    return httpsGetReturnsOneEthernetOnOwnStack(url);
  }

  if (WiFi.status() != WL_CONNECTED) {
    connectWifi();
    return false;
  }
  WiFiClientSecure client;
  client.setInsecure();
  HTTPClient http;
  http.begin(client, url);
  int code = http.GET();
  bool result = false;
  if (code == 200) {
    String body = http.getString();
    body.trim();
    result = (body == "1");
  } else {
    Serial.println("Request failed (WiFi), HTTP code: " + String(code));
  }
  http.end();
  return result;
}

// Re-checked periodically (not every loop() iteration — linkStatus() does
// a real SPI transaction) so a cable being pulled or plugged back in is
// noticed without needing a reboot either way.
void checkNetworkHealth() {
  unsigned long now = millis();
  if (now - lastLinkCheckMs < LINK_CHECK_INTERVAL_MS) return;
  lastLinkCheckMs = now;

  if (usingEthernet) {
    if (Ethernet.linkStatus() == LinkOFF) {
      consecutiveLinkOffReadings++;
      // Diagnostic: tells us whether the W5500 chip itself is still
      // responding over SPI at all (EthernetW5500) or not
      // (EthernetNoHardware, e.g. a loose SCLK/MOSI/MISO/CS wire) —
      // distinguishes "link genuinely down" from "can't even talk to the chip".
      Serial.print("LAN: hardwareStatus=");
      switch (Ethernet.hardwareStatus()) {
        case EthernetNoHardware: Serial.println("EthernetNoHardware"); break;
        case EthernetW5500: Serial.println("EthernetW5500"); break;
        default: Serial.println(String((int)Ethernet.hardwareStatus())); break;
      }
      Serial.println("LAN: link nezisteny (" + String(consecutiveLinkOffReadings) + "/" + String(LINK_OFF_CONFIRM_READINGS) + ")");
      if (consecutiveLinkOffReadings >= LINK_OFF_CONFIRM_READINGS) {
        Serial.println("LAN kabel odpojeny (potvrdene), prepinam na WiFi");
        usingEthernet = false;
        consecutiveLinkOffReadings = 0;
        connectWifi();
      }
    } else {
      consecutiveLinkOffReadings = 0;
    }
    return;
  }

  // Currently on WiFi — if a cable gets plugged in later, switch to LAN.
  if (tryStartEthernet()) {
    usingEthernet = true;
    consecutiveLinkOffReadings = 0;
    Serial.println("LAN kabel zistovany, prepinam z WiFi na LAN");
    showStatus("Prepnute na LAN", Ethernet.localIP().toString());
    delay(1500);
    showIdle();
  }
}

// PRIMARY path: forwards whatever the GM65 just decoded to gateScanCheckIn,
// which does the real validation (token match, not cancelled, ticket not
// already used) server-side and tells us whether to open the gate.
void checkInScannedTicket(const String& scannedText) {
  Serial.println("GM65 scanned: " + scannedText);
  showStatus("QR kod precitany", "Overujem...");
  String url = String(GATE_SCAN_CHECKIN_BASE_URL) + "?clubId=" + CLUB_ID + "&data=" + urlEncode(scannedText);
  if (httpGetReturnsOne(url)) {
    showStatus("QR schvaleny", "Vstup povoleny");
    openGateOnce();
  } else {
    Serial.println("Scan rejected (invalid, already used, or not confirmed)");
    showStatus("QR kod nie je platny", "Skuste znova");
    delay(REJECT_DISPLAY_MS);
    showIdle();
  }
}

// Reads whatever the GM65 has sent so far over UART2, one character at a
// time, accumulating into a line buffer until the module's own line
// terminator — this runs on every loop() iteration with no blocking delay,
// so a scan is never missed while the fallback poll below is also running.
// Treats EITHER \r or \n as a terminator (not just \n): a real unit of this
// module was confirmed, via a raw byte dump during bring-up, to end its
// output in just \r with no trailing \n at all — requiring \n specifically
// would have silently swallowed every single scan. Flushing on \r AND \n
// still handles a module that sends the more common \r\n pair safely: the
// second character arrives with the buffer already empty, so the
// length()>0 guard skips firing a duplicate check-in for the same scan.
void pollGm65() {
  while (gm65.available()) {
    char c = gm65.read();
    if (c == '\r' || c == '\n') {
      if (gm65Buffer.length() > 0) {
        checkInScannedTicket(gm65Buffer);
        gm65Buffer = "";
      }
    } else {
      gm65Buffer += c;
    }
  }
}

// FALLBACK path: polls gateStatus and returns true exactly once per real
// phone-confirmed scan — the Cloud Function itself marks each trigger
// "consumed" the first time it's read, so a dropped response here just
// means this one poll missed it; nothing is lost since the trigger doc
// would still read as unconsumed on the IMMEDIATELY NEXT poll unless THIS
// poll's read already consumed it. In the rare case this poll's HTTPS
// response never reaches the device at all (true network failure after
// the server already consumed it), that one scan's gate-open is simply
// missed — acceptable for a first prototype; a production install would
// want the server to retry delivery instead of consume-on-first-read.
void pollFallbackTrigger() {
  unsigned long now = millis();
  if (now - lastPollMs < POLL_INTERVAL_MS) return;
  lastPollMs = now;
  String url = String(GATE_STATUS_BASE_URL) + "?clubId=" + CLUB_ID;
  if (httpGetReturnsOne(url)) {
    showStatus("Telefon potvrdeny", "Vstup povoleny");
    openGateOnce();
  }
}

void loop() {
  pollGm65();
  pollFallbackTrigger();
  checkNetworkHealth();
}
