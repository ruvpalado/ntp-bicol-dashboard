// Shared by the account API and admin UI. A shared "master" login is not an
// individual account, even when the login form contains the owner's email.
function canManageAccountRequests(signedInAs) {
  return signedInAs === "ruvpalado@gmail.com";
}

module.exports = { canManageAccountRequests };
