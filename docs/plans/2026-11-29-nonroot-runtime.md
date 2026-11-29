# Nonroot Podman runtime implementation plan

**Goal:** Run the official Paseo Claude provider as a nonzero container UID while retaining the owning rootless host user's access and existing data.

**Architecture:** Both images default to an unprivileged `pi` user. Quadlet uses `UserNS=keep-id`, `User=%U`, and `Group=%G` so the service uses the actual owning host UID/GID inside the container. Existing files written by the old container UID 0 remain owned by that host account; no data or host-home chown is needed. Application scripts require Podman 4.9, the supported baseline for `UserNS=`; checksummed vendor files stay unchanged.

**Tech Stack:** Podman 4.9.3, rootless Quadlet, systemd user manager, Node 22, official Paseo 0.18.1 and Claude CLI 2.1.296.

1. Add a regression for rejecting root startup before touching persistent state. Extend the existing generator-based checks to assert keep-id and dynamic UID/GID. Run the regression red.
2. Create the image user and empty writable data mountpoint, restore that user after host-control package installation, and add the dynamic Quadlet mapping. Reject UID 0 in the real entrypoint; retain NoNewPrivileges, mounts, loopback publication, init and PATH. Raise application preflight versions and document the minimum.
3. Add runner-only real image acceptance: create a legacy rootless-root volume; retain byte contents, file modes and host ownership through keep-id startup/restart and export/import; exercise a private synthetic host-home and owner-only Unix sockets plus the real rootless Podman client. Do not mount or change a user's real home. Preserve existing backup/adoption/rollback implementations.
4. Use the installed, unchanged official Claude provider to initialize its real SDK child in default mode without sending a prompt. Assert the child UID/GID from /proc and require successful control-plane initialization. No account login, provider turn, bypass variable, server patch or altered permission mode is allowed. Authentication failures are failures, never accepted as successful login.
5. Run local functional tests and the five PR CI jobs. Record each image variant's UID/migration/provider evidence and layer results. Keep the PR draft and retain owner gates for real-host upgrades, browser/account binding, remote pairing and authenticated model turns.

CI follow-up: Podman 4.9 first-use volume initialization copies the image mountpoint's UID-1000 metadata even when the process user is overridden. Fresh Quadlet volumes therefore explicitly select canonical rootless UID/GID 0 and disable copy-up; restore uses the same creation options. The unchanged host owner then appears as the dynamic nonzero keep-id UID. The legacy fixture uses an absent image target to reproduce the old root-owned layout; fresh-volume startup/restart is tested separately. No recursive chown or privileged application startup is introduced.
