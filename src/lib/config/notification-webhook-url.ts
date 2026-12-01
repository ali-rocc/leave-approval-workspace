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

export function isAllowedNotificationWebhookUrl(
  value: string,
  nodeEnvironment: string | undefined,
  localDockerDeployment = false,
): boolean {
  try {
    const url = new URL(value);
    if (url.username || url.password || url.hash || url.search) return false;

    if (localDockerDeployment) {
      return (
        url.protocol === "http:" &&
        url.hostname === "n8n" &&
        url.port === "5678" &&
        url.pathname.startsWith("/webhook/") &&
        !url.pathname.startsWith("/webhook-test/")
      );
    }

    if (["development", "test"].includes(nodeEnvironment ?? "")) {
      const host = url.hostname.replace(/^\[|\]$/g, "");
      return (
        url.protocol === "https:" ||
        (url.protocol === "http:" &&
          ["localhost", "127.0.0.1", "::1"].includes(host))
      );
    }

    return (
      url.protocol === "https:" &&
      !isReservedProductionHost(url.hostname) &&
      url.pathname.startsWith("/webhook/") &&
      !url.pathname.startsWith("/webhook-test/")
    );
  } catch {
    return false;
  }
}
