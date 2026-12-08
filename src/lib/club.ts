import { deleteField, doc, updateDoc } from 'firebase/firestore'
import { db } from './firebase'

export interface ClubInfoUpdate {
  name: string
  email: string
  phone: string
  address: string
  website: string
}

/**
 * Owner/superadmin-only (enforced by the isOwnerOrAbove Firestore rule on
 * /clubs/{clubId}): updates the club's public name and contact details —
 * the same fields shown in the app header and its contact bar. Written as
 * dot-notation field paths so an empty string just clears that one field
 * instead of replacing the whole contact object.
 */
export async function updateClubInfo(clubId: string, update: ClubInfoUpdate): Promise<void> {
  await updateDoc(doc(db, 'clubs', clubId), {
    name: update.name,
    'contact.email': update.email,
    'contact.phone': update.phone,
    'contact.address': update.address,
    'contact.website': update.website
  })
}

/**
 * Owner/superadmin-only, same rule as updateFreeIceSmsPhone above. Set
 * from AdminClubSettingsPanel.tsx's Stripe card right under the connect
 * status, so turning payments on is a one-click follow-up to connecting a
 * Stripe account rather than needing a direct Firestore edit.
 */
export async function setPaymentsEnabled(clubId: string, enabled: boolean): Promise<void> {
  await updateDoc(doc(db, 'clubs', clubId), { paymentsEnabled: enabled })
}

/**
 * Owner/superadmin-only, same rule as updateFreeIceSmsPhone above. Set
 * from AdminQrPanel.tsx's "free ice list" QR section rather than the general
 * club-settings panel, since it's specifically the number the public free
 * ice list's SMS reservation button texts — see Club.freeIceSmsPhone.
 */
export async function updateFreeIceSmsPhone(clubId: string, phone: string): Promise<void> {
  await updateDoc(doc(db, 'clubs', clubId), { freeIceSmsPhone: phone })
}

export interface ArenaRedemptionConfigUpdate {
  pointsPerTicket: number | null
  // A curated list of discount tiers (percent + the points they cost) —
  // see LoyaltyDomainConfig's own doc comment. An empty array clears the
  // whole mode, same as `pointsPerTicket: null` does for the fixed one.
  percentTiers: { percent: number; points: number }[]
}

/**
 * Owner/superadmin-only (same `isOwnerOrAbove` rule on `clubs/{clubId}` —
 * no rules change needed, `loyalty` is just one more field it already
 * covers). Set from AdminLoyaltyPage.tsx's redemption-settings section —
 * see LoyaltyDomainConfig's own doc comment for what the two modes mean.
 * A `null`/empty value clears that mode entirely (e.g. the owner
 * un-configures the fixed exchange but keeps the percentage tiers),
 * written via `deleteField()` rather than `undefined`, which Firestore
 * rejects.
 */
export async function updateArenaRedemptionConfig(clubId: string, update: ArenaRedemptionConfigUpdate): Promise<void> {
  await updateDoc(doc(db, 'clubs', clubId), {
    'loyalty.arena.redemptionFixed':
      update.pointsPerTicket != null ? { pointsPerTicket: update.pointsPerTicket } : deleteField(),
    'loyalty.arena.redemptionPercentTiers': update.percentTiers.length > 0 ? update.percentTiers : deleteField()
  })
}

/**
 * Owner/superadmin-only, same rule as updateArenaRedemptionConfig above.
 * Flips one redemption mode's own on/off switch — see
 * LoyaltyDomainConfig.redemptionEnabled's own doc comment — independent
 * of its stored pointsPerTicket/percentTiers, so turning a mode off and
 * back on never requires re-entering its values.
 */
export async function setArenaRedemptionEnabled(clubId: string, mode: 'fixed' | 'percent', enabled: boolean): Promise<void> {
  await updateDoc(doc(db, 'clubs', clubId), {
    [`loyalty.arena.redemptionEnabled.${mode}`]: enabled
  })
}

/**
 * Owner/superadmin-only, same rule/reasoning as updateArenaRedemptionConfig
 * above — sets the flat "points per ticket" rate the Digitálna pokladňa
 * cash register uses for its "Pripísať body za vstupenky" action (see
 * LoyaltyDomainConfig.earnPointsPerTicket's own doc comment). `null`
 * clears it, disabling that action until reconfigured.
 */
export async function updateArenaEarnConfig(clubId: string, pointsPerTicket: number | null): Promise<void> {
  await updateDoc(doc(db, 'clubs', clubId), {
    'loyalty.arena.earnPointsPerTicket': pointsPerTicket != null ? pointsPerTicket : deleteField()
  })
}
