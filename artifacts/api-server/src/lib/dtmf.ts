/** Keypad tones as 8 kHz PCM16, sent in-band because Twilio media streams cannot send DTMF events. */
const KEYS = "123456789*0#";
const ROWS = [697, 770, 852, 941];
const COLS = [1209, 1336, 1477];

export function dtmfTones(digits: string, rate = 8000): Int16Array {
  const keys = [...digits].filter((d) => KEYS.includes(d)).slice(0, 20);
  const on = Math.round(rate * 0.2);
  const step = on + Math.round(rate * 0.1);
  const out = new Int16Array(keys.length * step);
  keys.forEach((key, k) => {
    const i = KEYS.indexOf(key);
    for (let n = 0; n < on; n++) {
      const t = (2 * Math.PI * n) / rate;
      out[k * step + n] = Math.round(9000 * (Math.sin(ROWS[Math.floor(i / 3)] * t) + Math.sin(COLS[i % 3] * t)));
    }
  });
  return out;
}
