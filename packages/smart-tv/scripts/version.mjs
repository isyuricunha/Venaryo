// A single stable version must be installable on both LG and Samsung.
export function resolveTvVersion(defaultVersion, override) {
  const version = override === undefined ? defaultVersion : override;
  // Samsung's widget format is x.y.z, with x/y <= 255 and z <= 65535.
  if (
    typeof version !== 'string' ||
    version.trim() !== version ||
    !/^(0|[1-9]\d{0,2})\.(0|[1-9]\d{0,2})\.(0|[1-9]\d{0,4})$/.test(version)
  ) {
    throw new Error('Invalid TV package version: expected stable x.y.z');
  }
  const [major, minor, patch] = version.split('.').map(Number);
  if (major > 255 || minor > 255 || patch > 65535) {
    throw new Error('TV package version is outside the supported device range');
  }
  return version;
}
