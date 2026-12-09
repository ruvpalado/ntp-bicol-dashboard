// Shared by the account API and admin UI. A shared "master" login is not an
// individual account, even when the login form contains the owner's email.
const ACCOUNT_OWNER_EMAIL = "ruvpalado@gmail.com";

function canManageAccountRequests(signedInAs) {
  return signedInAs === ACCOUNT_OWNER_EMAIL;
}

module.exports = { ACCOUNT_OWNER_EMAIL, canManageAccountRequests };
