import { describe, expect, it } from 'vitest';
import { assertPublicUrl, isPrivateAddress, readCapped, safeFetch, UnsafeUrlError } from '../src/safe-fetch.js';

const pub = async () => ['93.184.216.34'];

describe('isPrivateAddress', () => {
  it('flags loopback, private, link-local, metadata and mapped v6', () => {
    for (const ip of ['127.0.0.1', '10.1.2.3', '172.16.0.1', '192.168.1.1', '169.254.169.254', '100.64.0.1', '0.0.0.0', '::1', 'fd00::1', 'fe80::1', '::ffff:127.0.0.1'])
      expect(isPrivateAddress(ip), ip).toBe(true);
  });
  it('lets public addresses through', () => {
    for (const ip of ['93.184.216.34', '1.1.1.1', '2606:4700:4700::1111']) expect(isPrivateAddress(ip), ip).toBe(false);
  });
});

describe('assertPublicUrl', () => {
  it('rejects other schemes, localhost, private hosts and credentials', async () => {
    for (const u of ['file:///etc/passwd', 'ftp://x.org/a', 'http://localhost/a', 'http://169.254.169.254/latest', 'http://[::1]/', 'http://u:p@x.org/'])
      await expect(assertPublicUrl(u, pub), u).rejects.toBeInstanceOf(UnsafeUrlError);
    await expect(assertPublicUrl('https://card.example/agent.json', async () => ['10.0.0.5'])).rejects.toBeInstanceOf(UnsafeUrlError);
  });
  it('accepts a public https URL', async () => {
    expect((await assertPublicUrl('https://card.example/agent.json', pub)).hostname).toBe('card.example');
  });
});

describe('safeFetch', () => {
  it('re-checks every redirect hop', async () => {
    const f = (async () => new Response(null, { status: 302, headers: { location: 'http://127.0.0.1:8080/admin' } })) as unknown as typeof fetch;
    await expect(safeFetch('https://card.example/a', { fetch: f, resolve: pub })).rejects.toBeInstanceOf(UnsafeUrlError);
  });
  it('caps the body', async () => {
    await expect(readCapped(new Response('x'.repeat(2000)), 1000)).rejects.toBeInstanceOf(UnsafeUrlError);
    expect((await readCapped(new Response('ok'), 1000)).byteLength).toBe(2);
  });
});
