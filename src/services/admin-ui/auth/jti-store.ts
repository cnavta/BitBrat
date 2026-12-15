/**
 * Single-use memory for sign-in assertions (Sprint 75, technical-architecture.md 7.4): each assertion carries a
 * `jti`, and admin-ui accepts it once. An id is kept until the assertion's own `exp`, after which the assertion is
 * refused anyway, so forgetting it then is safe. admin-ui runs as one instance (`min: 1, max: 1`), so memory is enough.
 */
import { nowSeconds } from '../../../common/security/signed-token';

export class JtiStore {
  private readonly used = new Map<string, number>(); // jti -> exp, epoch seconds

  constructor(
    private readonly now: () => number = nowSeconds,
    /** A hard bound. Valid assertions are rare (one per sign-in), so reaching it means something is wrong: fail closed. */
    private readonly max = 10_000,
  ) {}

  /** True the first time a `jti` is seen before its `exp`; false for a replay (or when the store is full). */
  consume(jti: string, exp: number): boolean {
    const now = this.now();
    for (const [id, until] of this.used) {
      if (until <= now) this.used.delete(id);
    }
    if (this.used.has(jti)) return false;
    if (this.used.size >= this.max) return false;
    this.used.set(jti, exp);
    return true;
  }

  get size(): number {
    return this.used.size;
  }
}
