import { JtiStore } from '../jti-store';

describe('JtiStore: an assertion is accepted once', () => {
  it('accepts a jti the first time and refuses a replay', () => {
    const store = new JtiStore(() => 1000);
    expect(store.consume('a', 1060)).toBe(true);
    expect(store.consume('a', 1060)).toBe(false);
    expect(store.consume('b', 1060)).toBe(true);
    expect(store.size).toBe(2);
  });

  it('keeps an id until the assertion it came from has expired, then forgets it', () => {
    const clock = { t: 1000 };
    const store = new JtiStore(() => clock.t);
    expect(store.consume('a', 1060)).toBe(true);
    clock.t = 1059;
    expect(store.consume('a', 1060)).toBe(false);
    clock.t = 1060; // exp <= now: the assertion itself is refused by verifyToken from here on
    expect(store.consume('a', 1120)).toBe(true);
    expect(store.size).toBe(1);
  });

  it('drops expired ids when it is used, so the table does not grow without limit', () => {
    const clock = { t: 0 };
    const store = new JtiStore(() => clock.t);
    for (let i = 0; i < 50; i++) store.consume(`id-${i}`, 60);
    expect(store.size).toBe(50);
    clock.t = 61;
    store.consume('fresh', 121);
    expect(store.size).toBe(1);
  });

  it('refuses everything once the table is full of live ids (it fails closed), and recovers when they expire', () => {
    const clock = { t: 0 };
    const store = new JtiStore(() => clock.t, 3);
    expect(store.consume('a', 60)).toBe(true);
    expect(store.consume('b', 60)).toBe(true);
    expect(store.consume('c', 60)).toBe(true);
    expect(store.consume('d', 60)).toBe(false);
    clock.t = 60;
    expect(store.consume('d', 120)).toBe(true);
  });
});
