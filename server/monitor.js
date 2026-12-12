import dns from 'node:dns/promises';
import https from 'node:https';
import ipaddr from 'ipaddr.js';

const REQUEST_TIMEOUT_MS = 5_000;

function isPublicAddress(address) {
  try {
    return ipaddr.process(address).range() === 'unicast';
  } catch {
    return false;
  }
}

export function validateUrl(value) {
  if (typeof value !== 'string' || value.length > 2_048) {
    throw new Error('A valid HTTPS URL (maximum 2048 characters) is required');
  }

  let url;
  try {
    url = new URL(value);
  } catch {
    throw new Error('Enter a valid URL');
  }

  if (
    url.protocol !== 'https:' ||
    !url.hostname ||
    url.username ||
    url.password ||
    (url.port && url.port !== '443') ||
    url.hostname.includes(':') // IPv6 literals are unsupported.
  ) {
    throw new Error('Use a public HTTPS URL on port 443 without embedded credentials');
  }

  // Reject non-public IPv4 literals before looking up any hostnames.
  if (ipaddr.IPv4.isIPv4(url.hostname) && !isPublicAddress(url.hostname)) {
    throw new Error('Use a public HTTPS URL on port 443 without embedded credentials');
  }

  return url;
}

export async function probe(value) {
  const startedAt = Date.now();
  try {
    const url = validateUrl(value);
    const addresses = await dns.lookup(url.hostname, { all: true, verbatim: true });

    if (!addresses.length || addresses.some(({ address }) => !isPublicAddress(address))) {
      throw new Error('Non-public address blocked');
    }

    const pinnedAddress = addresses[0];
    const status = await new Promise((resolve, reject) => {
      const request = https.request(
        url,
        {
          method: 'HEAD',
          timeout: REQUEST_TIMEOUT_MS,
          lookup: (_hostname, options, callback) => {
            // Connect using the validated DNS answer to prevent DNS rebinding.
            if (options?.all) callback(null, [pinnedAddress]);
            else callback(null, pinnedAddress.address, pinnedAddress.family);
          },
        },
        (response) => {
          response.resume();
          resolve(response.statusCode ?? 0);
        },
      );

      request.setTimeout(REQUEST_TIMEOUT_MS, () => {
        request.destroy(new Error('Request timed out'));
      });
      request.on('error', reject);
      request.end();
    });

    return {
      up: status >= 200 && status < 400,
      latency: Date.now() - startedAt,
      status,
    };
  } catch {
    return { up: false, latency: Date.now() - startedAt, status: 0 };
  }
}
