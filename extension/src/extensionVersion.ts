import packageJson from "../package.json";

const SEMVER = /^\d+\.\d+\.\d+$/;

/** Version the running extension sends to the hub. Taken from the packaged package.json. */
export function extensionVersionFromPackage(pkg: { version?: unknown }): string {
  const version = typeof pkg.version === "string" ? pkg.version.trim() : "";
  if (!SEMVER.test(version)) {
    throw new Error("armada-agent package.json version is missing");
  }
  return version;
}

export const EXTENSION_VERSION = extensionVersionFromPackage(packageJson);
