// PIN rules shared by every place a PIN is set (self-service change,
// manager adding/resetting staff, owner adding/resetting managers).
//
// A 4-digit PIN only has 10,000 options, so the guessable ones are
// refused outright: 0000, 1111 … 9999, and straight runs like 1234
// or 4321. Returns an error message, or null when the PIN is fine.
export function pinProblem(pin: string): string | null {
  if (!/^\d{4}$/.test(pin)) return 'PIN must be exactly 4 digits.'

  if (/^(\d)\1{3}$/.test(pin)) {
    return 'That PIN is too easy to guess (all the same number). Choose another.'
  }

  const d = pin.split('').map(Number)
  const up   = d.every((n, i) => i === 0 || n === d[i - 1] + 1)
  const down = d.every((n, i) => i === 0 || n === d[i - 1] - 1)
  if (up || down) {
    return 'That PIN is too easy to guess (numbers in a row). Choose another.'
  }

  return null
}
