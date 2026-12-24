// ***********************************************
// This example commands.js shows you how to
// create various custom commands and overwrite
// existing commands.
//
// For more comprehensive examples of custom
// commands please read more here:
// https://on.cypress.io/custom-commands
// ***********************************************
//
//
// -- This is a parent command --
// Cypress.Commands.add('login', (email, password) => { ... })
//
//
// -- This is a child command --
// Cypress.Commands.add('drag', { prevSubject: 'element'}, (subject, options) => { ... })
//
//
// -- This is a dual command --
// Cypress.Commands.add('dismiss', { prevSubject: 'optional'}, (subject, options) => { ... })
//
//
// -- This will overwrite an existing command --
// Cypress.Commands.overwrite('visit', (originalFn, url, options) => { ... })


// Turns MeroShare's login response into { ok, reason, hint }.
// MeroShare can answer 200 and still refuse to show the menu: it redirects to a
// renewal / change-password / PIN page depending on the flags in the body.
const readLoginResponse = (response) => {
  if (!response) return { ok: false, reason: 'No response from the MeroShare login server' };

  const body = response.body || {};
  if (response.statusCode !== 200) {
    const message = body.message || (Array.isArray(body) && body.map((e) => e.message).join('; '));
    return { ok: false, reason: `Login rejected (HTTP ${response.statusCode}): ${message || 'no message given'}` };
  }

  const blockers = [];
  if (body.changePassword) blockers.push('password must be changed');
  if (body.accountExpired) blockers.push('MeroShare account expired, renew it');
  if (body.dematExpired) blockers.push('Demat account expired, renew it');
  if (body.isTransactionPINNotSetBefore) blockers.push('transaction PIN is not set');
  if (body.isTransactionPINReset) blockers.push('transaction PIN was reset, set a new one');
  if (blockers.length > 0) return { ok: false, reason: `Login accepted, but ${blockers.join('; ')}` };

  return { ok: true, hint: body.passwordExpired ? 'MeroShare says the password has expired' : '' };
};

// Yields { ok, reason, hint } so the caller can report why a login did not work.
Cypress.Commands.add("login", (password, username, dp) => {
  cy.intercept('POST', '**/api/meroShare/auth/').as('auth');

  // Special characters such as "{" must be typed as they are
  cy.get('#password').clear().type(password, { log: false, parseSpecialCharSequences: false });
  cy.get('#username').clear().type(username).should('have.value', username);

  // select the DP
  cy.get("#selectBranch").click();
  cy.get('ul li').contains(dp, { matchCase: false }).click();

  cy.get('button').contains("Login").click();
  cy.wait('@auth', { responseTimeout: 60000 }).then(({ response }) => cy.wrap(readLoginResponse(response), { log: false }));
});
