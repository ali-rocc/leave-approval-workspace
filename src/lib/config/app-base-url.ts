function isPrivateIpv4(hostname: string): boolean {
  const octets = hostname.split(".").map(Number);
  if (
    octets.length !== 4 ||
    octets.some((octet) => !Number.isInteger(octet) || octet < 0 || octet > 255)
  ) {
    return false;
  }

  return (
    octets[0] === 10 ||
    octets[0] === 127 ||
    (octets[0] === 172 && octets[1]! >= 16 && octets[1]! <= 31) ||
    (octets[0] === 192 && octets[1] === 168)
  );
}

function isReservedProductionHost(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, "");
  return (
    ["localhost", "::1"].includes(host) ||
    host.endsWith(".local") ||
    host.endsWith(".test") ||
    host.endsWith(".example") ||
    host.endsWith(".invalid") ||
    ["example.com", "example.net", "example.org"].some(
      (domain) => host === domain || host.endsWith(`.${domain}`),
    ) ||
    isPrivateIpv4(host)
  );
}

/**
 * Email links must use one canonical browser origin so session cookies and
 * tab-scoped confirmation state are not split between localhost and a LAN IP.
 * Plain HTTP is limited to loopback/private-address development; deployed
 * environments always require HTTPS.
 */
export function isAllowedAppBaseUrl(
  value: string,
  nodeEnvironment: string | undefined,
): boolean {
  try {
    const url = new URL(value);
    if (
      url.username ||
      url.password ||
      url.pathname !== "/" ||
      url.search ||
      url.hash
    ) {
      return false;
    }

    if (url.protocol === "https:") {
      return (
        ["development", "test"].includes(nodeEnvironment ?? "") ||
        !isReservedProductionHost(url.hostname)
      );
    }
    if (
      url.protocol !== "http:" ||
      !["development", "test"].includes(nodeEnvironment ?? "")
    ) {
      return false;
    }

    return (
      ["localhost", "127.0.0.1", "::1", "[::1]"].includes(url.hostname) ||
      isPrivateIpv4(url.hostname)
    );
  } catch {
    return false;
  }
}
