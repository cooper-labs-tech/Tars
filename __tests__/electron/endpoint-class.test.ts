import { describe, it, expect } from 'vitest';
import { ENDPOINT_PROVIDERS, PUBLIC_API_HOSTS, endpointClassOf } from '../../electron/services/endpoint-class';
import { transportOf } from '../../electron/services/inference-endpoints';

/**
 * Who serves a traced session's model, comparable across installs (the outside project's need, 01/12; the back-office's
 * contract: backoffice/API.md § 5, `endpointProvider` and `endpointHost`, migration 012_endpoint_class). Classified
 * from the address the owner approved, the one the session was traced at. Written before the code. How it can fail:
 *
 * C1. A public API host on Tars's list is not named by its provider (api.openai.com openai, api.anthropic.com
 *     anthropic, openrouter.ai openrouter, generativelanguage.googleapis.com google, api.deepseek.com deepseek), or its
 *     host is not given.
 * C2. The host's case, a port, a path or a trailing slash changes the class.
 * C3. A look-alike is taken for a listed host: a longer name ending or starting with it, a subdomain of it, its name in
 *     the path or in the user part of the URL.
 * C4. A host is given for an address off the list: another public host, a private address, a name on the network. A
 *     private or network host must never leave Tars.
 * C5. A loopback or private-network address is not `local`: 127/8, localhost and *.localhost, ::1, 10/8, 172.16/12,
 *     192.168/16, 100.64/10, fc00::/7, fe80::/10.
 * C6. A public address or name off the list is not `other`.
 * C7. A class outside the back-office's closed list is given.
 * C8. No address, or one that does not parse, is given a class: the fields stay absent.
 * C9. `local` drifts from the proxy's own rule of a private address (transportOf), over plain http. (QA's gate at
 *     1d7dfe530, after the code, which already met it:) or a name on the network (.lan, .local, .home.arpa) is guessed
 *     local by its name, in the class and in the proxy's rule alike: no name is resolved or guessed, it is `other`.
 */

describe('an endpoint\'s class, from its approved address', () => {
  it('C1. each public API host on the list: its provider, and its host', () => {
    expect(endpointClassOf('https://api.openai.com/v1')).toEqual({ provider: 'openai', host: 'api.openai.com' });
    expect(endpointClassOf('https://api.anthropic.com/v1')).toEqual({ provider: 'anthropic', host: 'api.anthropic.com' });
    expect(endpointClassOf('https://openrouter.ai/api/v1')).toEqual({ provider: 'openrouter', host: 'openrouter.ai' });
    expect(endpointClassOf('https://generativelanguage.googleapis.com/v1beta/openai')).toEqual({ provider: 'google', host: 'generativelanguage.googleapis.com' });
    expect(endpointClassOf('https://api.deepseek.com/v1')).toEqual({ provider: 'deepseek', host: 'api.deepseek.com' });
    expect(Object.keys(PUBLIC_API_HOSTS).sort()).toEqual(['api.anthropic.com', 'api.deepseek.com', 'api.openai.com', 'generativelanguage.googleapis.com', 'openrouter.ai']);
  });

  it('C2. case, port, path and a trailing slash change nothing', () => {
    for (const url of ['https://API.OpenAI.com/v1', 'https://api.openai.com:443/v1/', 'https://api.openai.com', 'http://api.openai.com:8080/x/y']) {
      expect(endpointClassOf(url), url).toEqual({ provider: 'openai', host: 'api.openai.com' });
    }
  });

  it('C3. a look-alike is no listed host', () => {
    for (const url of [
      'https://api.openai.com.evil.example/v1', 'https://evil.api.openai.com/v1', 'https://xapi.openai.com/v1',
      'https://openrouter.ai.example/api/v1', 'https://evil.example/api.openai.com/v1', 'https://api.openai.com@evil.example/v1',
      'https://api.openai.com./v1',
    ]) {
      expect(endpointClassOf(url), url).toEqual({ provider: 'other' });
    }
  });

  it('C4. no host is given off the list: another public host, a private address, a network name', () => {
    for (const url of ['https://inference.example.com/v1', 'http://192.168.1.20:8000/v1', 'http://10.0.0.5/v1', 'https://gpu-box.lan/v1', 'http://[fd12::1]:9000/v1', 'http://127.0.0.1:9/v1']) {
      const c = endpointClassOf(url);
      expect(c, url).not.toHaveProperty('host');
    }
  });

  it('C5. loopback and private networks are local', () => {
    for (const url of [
      'http://127.0.0.1:9/v1', 'http://127.8.9.10/v1', 'http://localhost:11434/v1', 'http://models.localhost/v1', 'http://[::1]:8000/v1',
      'http://10.1.2.3/v1', 'http://172.16.0.1/v1', 'http://172.31.255.254/v1', 'http://192.168.0.10/v1', 'http://100.64.0.1/v1',
      'http://100.127.255.1/v1', 'http://[fc00::1]/v1', 'http://[fd12:3456::1]/v1', 'http://[fe80::1]/v1', 'https://10.1.2.3/v1',
    ]) {
      expect(endpointClassOf(url), url).toEqual({ provider: 'local' });
    }
  });

  it('C6. a public address or name off the list is other', () => {
    for (const url of ['https://inference.example.com/v1', 'http://8.8.8.8/v1', 'http://192.0.2.10:9000/v1', 'http://172.32.0.1/v1', 'http://100.128.0.1/v1', 'https://api.mistral.ai/v1']) {
      expect(endpointClassOf(url), url).toEqual({ provider: 'other' });
    }
  });

  it('C7. every class is on the back-office\'s closed list', () => {
    expect([...ENDPOINT_PROVIDERS].sort()).toEqual(['anthropic', 'deepseek', 'google', 'local', 'openai', 'openrouter', 'other']);
    for (const url of ['https://api.openai.com/v1', 'http://127.0.0.1/v1', 'https://x.example/v1', 'https://openrouter.ai/api/v1']) {
      expect(ENDPOINT_PROVIDERS, url).toContain(endpointClassOf(url)!.provider);
    }
  });

  it('C8. no address, or one that does not parse: no class', () => {
    for (const url of [undefined, null, '', 'not a url', '://x', 'api.openai.com/v1']) {
      expect(endpointClassOf(url as string | null | undefined), String(url)).toBeNull();
    }
  });

  it('C9. local is the proxy\'s own private address, over plain http', () => {
    for (const host of ['127.0.0.1', 'localhost', '10.9.8.7', '172.20.1.1', '192.168.5.5', '100.100.100.100', '[fd00::5]', '8.8.8.8', '172.32.1.1', 'inference.example.com']) {
      const url = `http://${host}/v1`;
      expect(endpointClassOf(url)!.provider === 'local', url).toBe(transportOf(url) === 'http-private');
    }
    for (const name of ['gpu-box.lan', 'printer.local', 'nas.home.arpa']) {
      const url = `http://${name}/v1`;
      expect([endpointClassOf(url), transportOf(url)], url).toEqual([{ provider: 'other' }, 'http-public']);
    }
  });
});
