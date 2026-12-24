// Parse MEMBERS_INFO from environment variable
const membersInfo = JSON.parse(Cypress.env('MEMBERS_INFO') || '[]');

// Shared configuration
const sharedConfig = {
  maximum_share_price: Cypress.env('MAX_IPO_PRICE'),
  kitta: Cypress.env('KITTA'),
  // Only checks that each member can log in and see the IPO list; never applies
  loginOnly: String(Cypress.env('LOGIN_ONLY')) === 'true'
};

// Run tests for each member
membersInfo.forEach((member, index) => {
  describe(`Meroshare Automation - ${member.name}`, () => {
    const result = {
      username: member.USER_NAME,
      password: member.PASSWORD,
      dp: member.DP,
      maximum_share_price: sharedConfig.maximum_share_price,
      kitta: sharedConfig.kitta,
      crn: member.CRN,
      transactionPin: member.TRANSACTION_PIN,
      bankName: member.BANK_NAME
    }

    let eligibleIPOs = [];
    let applicationResults = {
      member: member.name,
      totalIPOs: 0,
      eligibleIPOs: 0,
      appliedIPOs: [],
      // Stays like this until the site opens, so the workflow knows a retry is safe
      status: 'site_not_opened',
      message: ''
    };

    // Runs even when login fails, so there is always a result to report
    after(() => {
      cy.writeFile(`cypress/results/${member.name}-result.json`, applicationResults, { log: false });
    });

    before(() => {
      // Keep the reason of any failure, so the notification can say what went wrong
      cy.on('fail', (err) => {
        if (!applicationResults.message) {
          applicationResults.message = err.message.split('\n')[0].slice(0, 300);
        }
        throw err;
      });

      // Stagger members to avoid rate limiting from MeroShare server
      if (index > 0) {
        cy.wait(index * 5000);
      }

      cy.intercept("POST", "https://webbackend.cdsc.com.np/api/meroShare/companyShare/applicableIssue/").as("applicableshare");
      cy.intercept("POST", "https://webbackend.cdsc.com.np/api/meroShare/applicantForm/share/apply").as('apply_share');

      cy.visit('/');
      cy.get('#username').should('be.visible').then(() => {
        applicationResults.status = 'error';
      });
      cy.login(result.password, result.username, result.dp).then((login) => {
        if (!login.ok) {
          applicationResults.status = 'login_failed';
          applicationResults.message = login.reason;
          throw new Error(login.reason);
        }
        if (login.hint) cy.log(login.hint);
      });

      cy.get('li.nav-item', { timeout: 30000 }).should('be.visible');
      cy.get('li.nav-item').contains("My ASBA", { matchCase: false }).click();

      cy.wait("@applicableshare").then((resp) => {
        const response = resp.response.body.object;
        applicationResults.totalIPOs = response.length;

        const filtered = response.filter((data) => {
          const eligible = !data.action &&
            data.shareTypeName === "IPO" &&
            data.shareGroupName === "Ordinary Shares" &&
            data.subGroup === "For General Public";

          if (eligible) {
            cy.log(`${member.name} - ELIGIBLE: ${data.companyName}`);
          } else {
            const reasons = [];
            if (data.action) reasons.push('Already applied');
            if (data.shareTypeName !== "IPO") reasons.push(`Type=${data.shareTypeName}`);
            if (data.shareGroupName !== "Ordinary Shares") reasons.push(`Group=${data.shareGroupName}`);
            if (data.subGroup !== "For General Public") reasons.push(`SubGroup=${data.subGroup}`);
            cy.log(`${member.name} - FILTERED: ${data.companyName} [${reasons.join(', ')}]`);
          }
          return eligible;
        });

        applicationResults.eligibleIPOs = filtered.length;
        eligibleIPOs.push(...filtered);
      });
    });

    it('Apply for Share', () => {
      if (sharedConfig.loginOnly) {
        applicationResults.status = 'login_ok';
        return;
      }

      if (eligibleIPOs.length === 0) {
        cy.log(`${member.name}: No eligible IPOs to apply`);
        applicationResults.status = applicationResults.totalIPOs > 0 ? 'not_eligible' : 'no_ipos';
        return;
      }

      const maxPrice = Number(result.maximum_share_price);
      expect(maxPrice, 'MAX_IPO_PRICE must be a number above 0').to.be.greaterThan(0);

      eligibleIPOs.forEach((data) => {
        // Re-intercept for this navigation
        cy.intercept("POST", "https://webbackend.cdsc.com.np/api/meroShare/companyShare/applicableIssue/").as("applicableshare2");
        cy.intercept("GET", "https://webbackend.cdsc.com.np/api/meroShare/active/*").as("shareDetail");
        cy.intercept("GET", "https://webbackend.cdsc.com.np/api/meroShare/applicantForm/customerType/**").as("customerType");

        cy.visit('/');
        cy.get('li.nav-item').contains("My ASBA", { matchCase: false }).click();

        // Wait for the company list to fully load before interacting
        cy.wait("@applicableshare2");

        // Normalize whitespace - API sometimes returns double spaces in company names
        const companyName = data.companyName.replace(/\s+/g, ' ').trim();

        cy.get(".company-list .company-name span[tooltip='Company Name']")
          .contains(companyName)
          .should('be.visible');

        cy.get(".company-list").contains(companyName).parents('.company-list').within(() => {
          cy.get(".action-buttons button").click();
        });

        // MeroShare first checks whether this account may apply for this issue
        cy.wait("@customerType").then(({ response: check }) => {
          if (check.statusCode >= 400) {
            applicationResults.appliedIPOs.push({ company: companyName, scrip: data.scrip, status: 'failed', message: check.body.message });
            return;
          }

          cy.wait("@shareDetail").then(({ response }) => {
            const price = Number(response.body.sharePerUnit);
            // Never apply when the price is unknown
            expect(price, `price per unit of ${companyName}`).to.be.greaterThan(0);

            if (price > maxPrice) {
              cy.log(`${member.name}: Skipping ${companyName}, price ${price} is above the limit ${maxPrice}`);
              applicationResults.appliedIPOs.push({ company: companyName, scrip: data.scrip, status: 'over_price', message: `Price ${price} is above the limit ${maxPrice}` });
              return;
            }

            cy.log(`${member.name}: Applying for ${companyName}`);

            // Wait for bank dropdown to populate
            cy.get('#selectBank option').should('have.length.gt', 1);

            // Select bank
            if (!result.bankName || result.bankName.trim() === '') {
              cy.get("#selectBank").select(1);
            } else {
              cy.get('#selectBank option').then($options => {
                const banks = [...$options]
                  .map(opt => ({ value: opt.value, text: opt.text.trim() }))
                  .filter(opt => opt.text && opt.text !== 'Please choose one');

                const match = banks.find(b =>
                  b.text.toUpperCase().includes(result.bankName.toUpperCase()) ||
                  result.bankName.toUpperCase().includes(b.text.toUpperCase())
                );

                if (match) {
                  cy.log(`${member.name}: Selecting bank: ${match.text}`);
                  cy.get("#selectBank").select(match.value);
                } else {
                  cy.log(`${member.name}: Bank not found, using first available`);
                  cy.get("#selectBank").select(banks[0].value);
                }
              });
            }

            cy.get('#selectBank').should('not.have.value', '');

            // Select account number
            cy.get('#accountNumber').should('be.visible')
              .find('option').should('have.length.gt', 1)
              .eq(1).then($opt => {
                cy.get('#accountNumber').select($opt.val());
              });

            // Fill form
            cy.get('#appliedKitta').clear().type(result.kitta).should("have.value", `${result.kitta}`);
            cy.get("#crnNumber").clear().type(result.crn, { log: false });
            cy.get('#disclaimer').check().should("be.checked");
            cy.get('button').contains("proceed", { matchCase: false }).click();
            cy.get("#transactionPIN").type(result.transactionPin, { log: false });
            cy.get("button").contains("Apply").click();

            cy.wait('@apply_share', { timeout: 30000 }).then((resp) => {
              const statusCode = resp.response.statusCode;
              const message = resp.response.body.message;
              const status = statusCode === 201 ? 'success' : statusCode === 409 ? 'already_applied' : 'failed';
              cy.log(`${member.name}: ${companyName}: ${status}`);
              applicationResults.appliedIPOs.push({ company: companyName, scrip: data.scrip, status, message });
            });
          });
        });
      });

      // One rejected IPO must not stop the others, so judge the run at the end
      cy.then(() => {
        const has = (status) => applicationResults.appliedIPOs.some((ipo) => ipo.status === status);
        applicationResults.status = has('failed') ? 'failed'
          : has('success') ? 'applied'
          : has('already_applied') ? 'already_applied'
          : 'over_price';
        expect(applicationResults.status, 'application status').to.not.equal('failed');
      });
    });
  });
});
