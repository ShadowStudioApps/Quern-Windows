export interface PinLockableProfile {
  id: string;
  pinCode?: string | null;
}

export const PIN_MAX_ATTEMPTS = 5;
export const PIN_LOCKOUT_MS = 30_000;

/**
 * Matches Android `PinHasher.isHashed` prefix check on the frontend.
 * Full PBKDF2-HMAC-SHA256 verification and validation happen in Rust.
 */
export function isProfileLocked(profile: PinLockableProfile | null | undefined): boolean {
  const code = profile?.pinCode?.trim();
  if (!code) return false;
  const parts = code.split(":");
  if (parts.length !== 4 || parts[0] !== "pbkdf2v1") return false;
  const iter = Number(parts[1]);
  return Number.isInteger(iter) && iter >= 10_000 && iter <= 1_000_000 && parts[2].length > 0 && parts[3].length > 0;
}

/**
 * Matches Android `ProfileLaunchGatePolicy.requiresPinForSelection`:
 * - Launch gate (`isLaunchGate === true`): EVERY locked profile (including the active one) requires PIN.
 * - Rail picker inside an already-unlocked session (`isLaunchGate === false`):
 *   only the already-unlocked profile (`unlockedProfileId`) skips the PIN.
 */
export function requiresPinForSelection(
  profile: PinLockableProfile,
  isLaunchGate: boolean,
  unlockedProfileId: string | null
): boolean {
  if (!isProfileLocked(profile)) return false;
  if (isLaunchGate) return true;
  return profile.id !== unlockedProfileId;
}

/**
 * Matches Android `ProfileLaunchGatePolicy.requiresSingleProfileLaunchPin`:
 * Cold start with a single locked profile must gate Home behind the PIN keypad.
 */
export function requiresSingleProfileLaunchPin(
  profiles: readonly PinLockableProfile[],
  activeProfile: PinLockableProfile | null | undefined,
  unlockedProfileId: string | null
): boolean {
  if (!activeProfile) return false;
  return profiles.length <= 1 && isProfileLocked(activeProfile) && unlockedProfileId !== activeProfile.id;
}

/**
 * P3: Editing or deleting a locked profile (from picker edit mode or Settings > Profile)
 * requires entering its PIN first, unless it is the profile already unlocked in this app run.
 */
export function requiresPinForManage(
  profile: PinLockableProfile,
  unlockedProfileId: string | null
): boolean {
  return isProfileLocked(profile) && profile.id !== unlockedProfileId;
}

/**
 * Matches Android `ProfileLaunchGatePolicy.canDismissPickerWithBack`:
 * Disallowed on the launch gate when the active profile is locked and not yet unlocked.
 */
export function canDismissPickerWithBack(
  isLaunchGate: boolean,
  activeProfile: PinLockableProfile | null | undefined,
  unlockedProfileId: string | null
): boolean {
  if (!isLaunchGate) return true;
  if (!activeProfile || !isProfileLocked(activeProfile)) return true;
  return unlockedProfileId === activeProfile.id;
}

/**
 * Matches Android `PinAttemptTracker`:
 * 5 wrong attempts per profile -> 30-second lockout; resets on success.
 * Kept strictly in memory (never written to disk).
 */
export class PinAttemptTracker {
  private failedCounts = new Map<string, number>();
  private lockUntilMap = new Map<string, number>();

  lockoutRemainingSec(profileId: string, nowMs = Date.now()): number {
    const until = this.lockUntilMap.get(profileId) ?? 0;
    return Math.max(0, Math.ceil((until - nowMs) / 1000));
  }

  recordFailure(profileId: string, nowMs = Date.now()): number {
    const next = (this.failedCounts.get(profileId) ?? 0) + 1;
    if (next >= PIN_MAX_ATTEMPTS) {
      this.failedCounts.set(profileId, 0);
      this.lockUntilMap.set(profileId, nowMs + PIN_LOCKOUT_MS);
    } else {
      this.failedCounts.set(profileId, next);
    }
    return next;
  }

  recordSuccess(profileId: string): void {
    this.failedCounts.delete(profileId);
    this.lockUntilMap.delete(profileId);
  }
}

export const pinAttemptTracker = new PinAttemptTracker();
