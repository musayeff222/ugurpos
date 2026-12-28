import fs from "node:fs";
import path from "node:path";
import { randomBytes } from "node:crypto";

// Hostinger rotates hbuilds/versions/<id>/nodejs on every release.
// Keep the key outside public_html, uploads and all release directories.
export function hostingerKey(projectRoot) {
  const versions = path.dirname(path.dirname(projectRoot));
  const builds = path.dirname(versions);
  const domain = path.dirname(builds);
  if (path.basename(projectRoot) !== "nodejs" || path.basename(versions) !== "versions" ||
      path.basename(builds) !== "hbuilds" || path.basename(path.dirname(domain)) !== "domains") return null;
  const dir = path.join(domain, ".ugurpos-private");
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  function check(stat, isDir) {
    if (!(isDir ? stat.isDirectory() : stat.isFile()) || stat.uid !== process.getuid() || (stat.mode & 0o077))
      throw new Error("Unsafe permissions on private UgurPOS key storage");
  }
  check(fs.lstatSync(dir), true);
  const key = path.join(dir, "jwt.key");
  if (!fs.existsSync(key)) {
    const temp = path.join(dir, randomBytes(16).toString("hex"));
    fs.writeFileSync(temp, randomBytes(48).toString("hex"), { flag: "wx", mode: 0o600 });
    try {
      // Atomic creation: concurrent workers must all use the same complete key.
      fs.linkSync(temp, key);
    } catch (error) {
      if (error.code !== "EEXIST") throw error;
    } finally {
      fs.unlinkSync(temp);
    }
  }
  const fd = fs.openSync(key, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
  try {
    check(fs.fstatSync(fd), false);
    const value = fs.readFileSync(fd, "utf8");
    if (!/^[a-f0-9]{96}$/.test(value)) throw new Error("Invalid private signing key");
    return value;
  } finally {
    fs.closeSync(fd);
  }
}
