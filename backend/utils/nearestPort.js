// Nearest port by pickup state — carrier delivers to closest port, not the ocean POL
const NEAREST_PORT_BY_STATE = {
  FL: { city: "Jacksonville", state: "FL", zip: "32226" },
  GA: { city: "Brunswick",    state: "GA", zip: "31525" },
  SC: { city: "Charleston",   state: "SC", zip: "29405" },
  NC: { city: "Charleston",   state: "SC", zip: "29405" },
  VA: { city: "Norfolk",      state: "VA", zip: "23510" },
  MD: { city: "Baltimore",    state: "MD", zip: "21224" },
  DC: { city: "Baltimore",    state: "MD", zip: "21224" },
  DE: { city: "Wilmington",   state: "DE", zip: "19801" },
  PA: { city: "Wilmington",   state: "DE", zip: "19801" },
  NJ: { city: "Newark",       state: "NJ", zip: "07114" },
  NY: { city: "Newark",       state: "NJ", zip: "07114" },
  CT: { city: "Newark",       state: "NJ", zip: "07114" },
  RI: { city: "Providence",   state: "RI", zip: "02905" },
  MA: { city: "Providence",   state: "RI", zip: "02905" },
  NH: { city: "Providence",   state: "RI", zip: "02905" },
  TX: { city: "Houston",      state: "TX", zip: "77029" },
  LA: { city: "Houston",      state: "TX", zip: "77029" },
  CA: { city: "Long Beach",   state: "CA", zip: "90802" },
  OR: { city: "Long Beach",   state: "CA", zip: "90802" },
  WA: { city: "Long Beach",   state: "CA", zip: "90802" },
};

const nearestPortFor = (state) =>
  NEAREST_PORT_BY_STATE[String(state || "").trim().toUpperCase().slice(0, 2)] || null;

module.exports = { NEAREST_PORT_BY_STATE, nearestPortFor };
