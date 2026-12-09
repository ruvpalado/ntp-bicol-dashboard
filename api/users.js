// Admin-only: list accounts and approve/reject/revoke them. Mirrors the auth-gating pattern used by
// api/province-data.js and api/awards.js (isAuthenticated(req) check first, everything else after).
const { isAuthenticated, getSessionIdentity, safeEqual } = require("../lib/auth");
const { canManageAccountRequests } = require("../lib/accountRequestAccess");
const userStore = require("../lib/userStore");
const email = require("../lib/email");

module.exports = async (req, res) => {
  if (!isAuthenticated(req)) {
    res.status(401).json({ error: "Not authenticated." });
    return;
  }

  if (req.method === "GET") {
    try {
      const users = await userStore.getAllUsers();
      res.status(200).json({ users: users.map(userStore.publicUser), blobConfigured: userStore.blobConfigured() });
    } catch (err) {
      console.error("GET /api/users failed:", err);
      res.status(500).json({ error: err.message });
    }
    return;
  }

  if (req.method === "POST") {
    const body = req.body || {};
    const action = body.action;
    if (action === "setup_owner") {
      if (getSessionIdentity(req) !== "master" || !process.env.ADMIN_PASSWORD ||
          typeof body.adminPassword !== "string" || !safeEqual(body.adminPassword, process.env.ADMIN_PASSWORD)) {
        res.status(403).json({ error: "Owner setup requires the shared admin session and current shared admin password." });
        return;
      }
      if (typeof body.password !== "string" || body.password.length < 8 || body.password.length > 1024 ||
          body.password !== body.confirm || safeEqual(body.password, process.env.ADMIN_PASSWORD)) {
        res.status(400).json({ error: "Choose a matching owner password of 8–1024 characters, different from the shared admin password." });
        return;
      }
      try {
        const result = await userStore.setupOwnerAccount(body.password);
        if (!result.ok) {
          res.status(409).json({ error: result.reason === "already_configured"
            ? "Owner account is already configured or disabled. Sign in individually or use Forgot password; shared setup cannot overwrite it."
            : "Accounts changed during setup. Reload and try again." });
          return;
        }
        // Keep this session shared. The owner must explicitly sign in with the new credentials.
        res.status(200).json({ ok: true });
      } catch (err) {
        console.error("Owner account setup failed:", err.message);
        res.status(500).json({ error: "Owner setup could not be saved. Check account storage and try again." });
      }
      return;
    }
    const targetEmail = body.email;
    if (!targetEmail || !["approve", "reject", "revoke", "delete"].includes(action)) {
      res.status(400).json({ error: "Provide email and a valid action (approve/reject/revoke/delete)." });
      return;
    }
    const actor = getSessionIdentity(req);
    if (["approve", "reject", "delete"].includes(action) && !canManageAccountRequests(actor)) {
      res.status(403).json({ error: "Only the designated account owner can approve, reject, or delete account requests." });
      return;
    }
    try {
      let result;
      if (action === "approve") {
        result = await userStore.approveUser(targetEmail, actor);
        if (result.ok && email.configured()) {
          // Best-effort - approval itself already succeeded and is not rolled back if the
          // notification email fails to send.
          try {
            const baseUrl = email.baseUrlFromReq(req);
            await email.sendEmail({
              to: result.user.email,
              subject: "Your account has been approved - NTP Bicol Region Dashboard",
              html: email.accountApprovedEmailHtml({ name: result.user.name, baseUrl }),
            });
          } catch (mailErr) {
            console.error("POST /api/users approve: notification email failed:", mailErr);
          }
        }
      } else if (action === "reject") {
        result = await userStore.rejectUser(targetEmail);
      } else if (action === "delete") {
        result = await userStore.deleteUser(targetEmail);
      } else {
        result = await userStore.revokeUser(targetEmail);
      }
      if (!result.ok) {
        const msg = result.reason === "not_found" ? "No account with that email."
          : result.reason === "wrong_status" ? "That account is not in a state this action applies to."
          : "Action failed.";
        res.status(400).json({ error: msg });
        return;
      }
      res.status(200).json({ ok: true, user: userStore.publicUser(result.user) });
    } catch (err) {
      console.error("POST /api/users failed:", err);
      res.status(500).json({ error: err.message });
    }
    return;
  }

  res.status(405).json({ error: "Method not allowed" });
};
