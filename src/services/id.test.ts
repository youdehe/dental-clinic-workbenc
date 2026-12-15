import { describe, expect, it } from 'vitest';
import { sha256 } from './id';

describe('sha256', () => {
  it('分块计算与标准 SHA-256 空文件结果一致', async () => {
    await expect(sha256(new Blob([]))).resolves.toBe(
      'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
    );
  });

  it('跨多个 8MB 分块时结果保持不变', async () => {
    const chunk = new Uint8Array(8 * 1024 * 1024 + 17).fill(0x5a);
    const expected = await crypto.subtle.digest('SHA-256', chunk);
    const hex = Array.from(new Uint8Array(expected)).map((byte) => byte.toString(16).padStart(2, '0')).join('');
    await expect(sha256(new Blob([chunk]))).resolves.toBe(hex);
  });
});
