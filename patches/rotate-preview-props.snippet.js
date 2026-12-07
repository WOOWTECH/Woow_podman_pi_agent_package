// ---- Woow patch: Next >= 16.4 keeps the preview secrets in a second file ----------------------
// Next 16.4 loads the preview-mode secrets from <distDir>/server/preview-props.json
// (NextNodeServer.getPreviewProps) and compares the x-prerender-revalidate header against THAT
// copy, not against prerender-manifest.json. Rotating only the manifest therefore leaves the
// build-time (public) ID working: the proxy's password and Host/Origin checks stay bypassable.
// Rewrite the file with the very same fresh secrets. A layout without it (Next 16.3) needs
// nothing; a file that is dangling, unreadable, malformed or unwritable fails closed through the
// same warning-and-exit path as the manifest.
const PREVIEW_PROPS = path.join("server", "preview-props.json");
const PREVIEW_SECRET_KEYS = ["previewModeId", "previewModeSigningKey", "previewModeEncryptionKey"];

function rotatePreviewProps(distDir, secrets) {
  const link = path.join(distDir, PREVIEW_PROPS);
  try {
    fs.lstatSync(link);
  } catch (error) {
    return error && error.code === "ENOENT" ? { ok: true } : { ok: false, reason: "unreadable", error };
  }

  let target;
  let props;
  try {
    target = fs.realpathSync(link);
    props = JSON.parse(fs.readFileSync(target, "utf8"));
  } catch (error) {
    return { ok: false, reason: error && error.code === "ENOENT" ? "missing" : "unreadable", error };
  }
  if (!props || typeof props !== "object" || !PREVIEW_SECRET_KEYS.every((key) => typeof props[key] === "string")) {
    return { ok: false, reason: "unexpected-shape" };
  }

  for (const key of PREVIEW_SECRET_KEYS) props[key] = secrets[key];
  // Same private directory as the target (the runtime copy), renamed into place.
  const tempPath = path.join(path.dirname(target), `preview-props.json.${process.pid}.tmp`);
  try {
    fs.writeFileSync(tempPath, JSON.stringify(props), { mode: 0o600 });
    fs.renameSync(tempPath, target);
  } catch (error) {
    try {
      fs.rmSync(tempPath, { force: true });
    } catch {
      // Best effort: leaving a stray temp file is harmless.
    }
    return { ok: false, reason: "unwritable", error };
  }
  return { ok: true };
}
