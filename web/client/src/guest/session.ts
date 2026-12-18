/** A guest's place in a party, kept on the phone so a reload doesn't lose it. */
export interface GuestSession {
  partyId: string;
  participantId: string;
  token: string;
}

const key = (code: string) => `karaoke.guest.${code.toUpperCase()}`;
const NAME_KEY = 'karaoke.guestName';

export function loadGuest(code: string): GuestSession | null {
  try {
    const saved = JSON.parse(localStorage.getItem(key(code)) ?? 'null') as GuestSession | null;
    return saved?.token && saved.partyId && saved.participantId ? saved : null;
  } catch {
    return null;
  }
}

export const saveGuest = (code: string, session: GuestSession) => localStorage.setItem(key(code), JSON.stringify(session));
export const forgetGuest = (code: string) => localStorage.removeItem(key(code));

/** The name used last time, so the next party needs only a code. */
export const lastName = () => localStorage.getItem(NAME_KEY) ?? '';
export const rememberName = (name: string) => localStorage.setItem(NAME_KEY, name);
