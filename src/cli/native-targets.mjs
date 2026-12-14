// @ts-check

/** @param {string} os @param {string} cpu @param {string} triple @param {string} runner */
function target(os, cpu, triple, runner) {
  return {
    os,
    cpu,
    triple,
    runner,
    name: `@githits/cli-${os}-${cpu}`,
    executable: os === "win32" ? "bin/githits.exe" : "bin/githits",
  };
}

export const targets = [
  target("darwin", "x64", "x86_64-apple-darwin", "macos-15-intel"),
  target("darwin", "arm64", "aarch64-apple-darwin", "macos-15"),
  target("win32", "x64", "x86_64-pc-windows-msvc", "windows-2022"),
  target("win32", "arm64", "aarch64-pc-windows-msvc", "windows-11-arm"),
  target("linux", "x64", "x86_64-unknown-linux-musl", "ubuntu-24.04"),
  target("linux", "arm64", "aarch64-unknown-linux-musl", "ubuntu-24.04-arm"),
];
