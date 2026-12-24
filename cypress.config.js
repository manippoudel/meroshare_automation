require('dotenv').config();
const { defineConfig } = require("cypress");

module.exports = defineConfig({
  e2e: {
    setupNodeEvents(on, config) {
      // implement node event listeners here
    },
    baseUrl:"https://meroshare.cdsc.com.np/", 
    // MeroShare can be slow to load from GitHub's servers
    pageLoadTimeout: 120000,
    requestTimeout: 30000,
    env:{...process.env},
  },
});
