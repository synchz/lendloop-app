import { describe, expect, it } from "vitest";

import { PRODUCT_NAME, PRODUCT_TAGLINE } from "../../lib/brand";

describe("brand constants", () => {
  it("exposes the product name", () => {
    expect(PRODUCT_NAME).toBe("LendLoop");
  });

  it("exposes the product tagline", () => {
    expect(PRODUCT_TAGLINE).toBe("Borrow what you need. Lend what you don't.");
  });
});
