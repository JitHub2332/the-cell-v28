// settings.js — small persistent settings store for THE CELL.
// Hand damage is a real gameplay setting now (your hands take trauma only when ON).
// strengthModifier is reserved for the later strength system: very high strength plus
// hand damage ON can destroy your hands on a hard bare-knuckle punch.

export const DEFAULT_SETTINGS = Object.freeze({
  handDamage: true,
  clothing: true,
  strengthModifier: 1.0
});
const BOOL_KEYS = { handDamage: true, clothing: true };

export class GameSettings {
  constructor(initial = {}) {
    this.values = Object.assign({}, DEFAULT_SETTINGS, initial);
    this.listeners = new Set();
  }

  get(key) { return this.values[key]; }

  set(key, value) {
    if (!(key in DEFAULT_SETTINGS)) return false;
    const next = BOOL_KEYS[key] ? !!value : Math.max(0.25, Math.min(5, +value || 1));
    if (this.values[key] === next) return false;
    const prev = this.values[key];
    this.values[key] = next;
    for (const fn of this.listeners) { try { fn(key, next, prev); } catch (e) { /* UI must not break settings */ } }
    return true;
  }

  toggle(key) {
    if (!BOOL_KEYS[key]) return this.get(key);
    this.set(key, !this.values[key]);
    return this.values[key];
  }

  on(fn) { this.listeners.add(fn); return () => this.listeners.delete(fn); }

  summary() { return { ...this.values }; }
}
