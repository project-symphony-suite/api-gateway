import { describe, expect, it } from 'vitest';

describe('API gateway scaffold', () => {
  it('runs on the pinned Node toolchain', () => {
    expect(process.version).toMatch(/^v22\./);
  });
});
