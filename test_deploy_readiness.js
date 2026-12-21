// Pre-deploy smoke test: loads every serverless handler the way Vercel does and invokes it,
// catching the class of problem that only shows up in production - a bad export shape, a require
// that fails at cold start, a route that 500s, or a missing environment variable.
const fs = require("fs");
const path = require("path");

const results = [];
const check = (n, ok, msg) => results.push([n, !!ok, ok ? "" : (msg || "")]);

const ROOT = __dirname;
const apiFiles = fs.readdirSync(path.join(ROOT, "api")).filter((f) => f.endsWith(".js"));

// ---------------------------------------------------------------- 1. cold-start / export shape
// Vercel requires each api/*.js to export a function (or {default}). A file that throws while
// loading, or exports the wrong thing, becomes a 500 on first request.
for (const f of apiFiles) {
  const p = path.join(ROOT, "api", f);
  let mod, err = null;
  try { mod = require(p); } catch (e) { err = e; }
  check(`api/${f} loads at cold start`, !err, err && err.message);
  if (err) continue;
  const handler = typeof mod === "function" ? mod : (mod && mod.default);
  check(`api/${f} exports a handler function`, typeof handler === "function",
    "exported " + (typeof mod));
}

// ---------------------------------------------------------------- 2. lib modules load
for (const f of fs.readdirSync(path.join(ROOT, "lib")).filter((x) => x.endsWith(".js"))) {
  let err = null;
  try { require(path.join(ROOT, "lib", f)); } catch (e) { err = e; }
  check(`lib/${f} loads`, !err, err && err.message);
}

// ---------------------------------------------------------------- 3. vercel.json sanity
{
  let cfg = null, err = null;
  try { cfg = JSON.parse(fs.readFileSync(path.join(ROOT, "vercel.json"), "utf8")); }
  catch (e) { err = e; }
  check("vercel.json is valid JSON", !err, err && err.message);
  if (cfg) {
    const rewrites = cfg.rewrites || [];
    const dests = rewrites.map((r) => r.destination);
    check("vercel.json rewrites point at files that exist",
      dests.every((d) => {
        const rel = d.replace(/^\//, "") + ".js";
        return fs.existsSync(path.join(ROOT, rel));
      }),
      "missing: " + dests.filter((d) => !fs.existsSync(path.join(ROOT, d.replace(/^\//, "") + ".js"))).join(", "));
    // The new endpoints are file-routed (/api/<name>) and need no rewrite entry.
    check("province endpoints exist as routable files",
      fs.existsSync(path.join(ROOT, "api/province-upload.js")) &&
      fs.existsSync(path.join(ROOT, "api/province-data.js")));
  }
}

// ---------------------------------------------------------------- 4. build step works
{
  const gen = path.join(ROOT, "lib/assets.generated.js");
  check("assets.generated.js exists (build output committed)", fs.existsSync(gen));
  if (fs.existsSync(gen)) {
    let a = null, err = null;
    try { a = require(gen); } catch (e) { err = e; }
    check("assets.generated.js loads", !err, err && err.message);
    if (a) {
      check("bundle carries the dashboard template", typeof a.templatePart1 === "string" && a.templatePart1.length > 1000);
      check("bundle carries the dashboard JS", typeof a.dashboardJsFull === "string" && a.dashboardJsFull.length > 1000);
      check("bundle carries the KPI pipeline", typeof a.pipelineBrowserJs === "string" && a.pipelineBrowserJs.length > 1000);
      check("bundle is in sync with vendor/dashboard_js_full.txt",
        a.dashboardJsFull === fs.readFileSync(path.join(ROOT, "vendor/dashboard_js_full.txt"), "utf8"),
        "regenerate with: node scripts/generate-assets.js");
      check("bundle is in sync with vendor/dashboard_template_part1.txt",
        a.templatePart1 === fs.readFileSync(path.join(ROOT, "vendor/dashboard_template_part1.txt"), "utf8"),
        "regenerate with: node scripts/generate-assets.js");
    }
  }
}

// The deployment build itself must reject broken source, not just this optional smoke test.
{
  const { spawnSync } = require("child_process");
  const tmp = fs.mkdtempSync(path.join(require("os").tmpdir(), "ntp-build-check-"));
  try {
    for (const dir of ["scripts", "vendor", "api", "lib"]) {
      fs.cpSync(path.join(ROOT, dir), path.join(tmp, dir), { recursive: true });
    }
    const runBuild = () => spawnSync(process.execPath, ["scripts/generate-assets.js"], {
      cwd: tmp, encoding: "utf8", timeout: 30000,
    });
    const output = path.join(tmp, "lib/assets.generated.js");
    const cases = [
      ["vendor/dashboard_js_full.txt", "\n# Data privacy consent\n"],
      ["vendor/ntp_pipeline_browser.js", "\nconst broken = ];\n"],
      ["lib/provinceTemplate.js", "\nconst broken = ];\n"],
      ["api/index.js", "\nconst broken = ];\n"],
    ];
    for (const [file, invalid] of cases) {
      const target = path.join(tmp, file);
      const original = fs.readFileSync(target, "utf8");
      fs.writeFileSync(output, "previous build output");
      fs.appendFileSync(target, invalid);
      const result = runBuild();
      check(`build rejects syntax errors in ${file} before writing assets`,
        result.status !== null && result.status !== 0 &&
        result.stderr.includes(file) && result.stderr.includes("SyntaxError") &&
        fs.readFileSync(output, "utf8") === "previous build output",
        result.error ? result.error.message : result.stderr);
      fs.writeFileSync(target, original);
    }
    const valid = runBuild();
    check("build accepts valid browser and server source", valid.status === 0,
      valid.error ? valid.error.message : valid.stderr);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

// ---------------------------------------------------------------- 5. no bundled data remains
{
  check("no bundled KPI dataset ships with the app",
    !fs.existsSync(path.join(ROOT, "data/ntp_kpi_v4.json")));
  check("no data/ directory ships at all", !fs.existsSync(path.join(ROOT, "data")));
  check("legacy whole-region upload endpoint removed",
    !fs.existsSync(path.join(ROOT, "api/upload.js")));
  const kpiStoreSrc = fs.readFileSync(path.join(ROOT, "lib/kpiStore.js"), "utf8");
  check("kpiStore has no seed fallback", !/require\(["']\.\.\/data/.test(kpiStoreSrc));
  // Awardee Recognition itself stays; only its Activation Date gating was removed per instruction
  // ("only the activation date of Awardee Recognition must be removed not Awardee recognition itself").
  check("Awardee Recognition feature files are present",
    fs.existsSync(path.join(ROOT, "lib/awardsStore.js")) &&
    fs.existsSync(path.join(ROOT, "lib/awardRanking.js")) &&
    fs.existsSync(path.join(ROOT, "api/awards.js")));
  check("Activation Date feature has been fully removed",
    !fs.existsSync(path.join(ROOT, "lib/awardActivationStore.js")) &&
    !fs.existsSync(path.join(ROOT, "api/award-activation.js")));
  const consolidateSrc = fs.readFileSync(path.join(ROOT, "lib/consolidate.js"), "utf8");
  check("consolidation reads only province entries", !/getMaster/.test(consolidateSrc));
}

// Every server-rendered HTML document, including auth and error pages, needs the same tab icon.
function hasTabIcon(html) {
  const head = String(html).match(/<head>([\s\S]*?)<\/head>/i);
  return !!head && head[1].includes('href="/favicon.ico"') &&
    head[1].includes('type="image/png" sizes="512x512" href="/assets/favicon.png"');
}
{
  const png = fs.readFileSync(path.join(ROOT, "assets/favicon.png"));
  check("PNG tab icon is a valid 512x512 image",
    png.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])) &&
    png.readUInt32BE(16) === 512 && png.readUInt32BE(20) === 512);
  const ico = fs.readFileSync(path.join(ROOT, "favicon.ico"));
  const count = ico.readUInt16LE(4);
  const sizes = Array.from({ length: count }, (_, i) => (ico[6 + 16 * i] || 256));
  check("ICO tab icon supports standard browser sizes",
    ico.readUInt16LE(0) === 0 && ico.readUInt16LE(2) === 1 &&
    [16, 32, 48, 64, 128, 256].every((size) => sizes.includes(size)));
  for (const file of apiFiles) {
    const source = fs.readFileSync(path.join(ROOT, "api", file), "utf8");
    const heads = [...source.matchAll(/<head>[\s\S]*?<\/head>/gi)];
    for (const [index, head] of heads.entries()) {
      check(`api/${file} HTML document ${index + 1} declares the tab icons`, hasTabIcon(head[0]));
    }
  }
}

// ---------------------------------------------------------------- 6. the public page renders
// Two paths matter now: the awaiting-uploads page when nothing is stored, and the real dashboard
// once a consolidated dataset exists.
{
  const savedTok = process.env.BLOB_READ_WRITE_TOKEN, savedId = process.env.BLOB_STORE_ID;
  delete process.env.BLOB_READ_WRITE_TOKEN; delete process.env.BLOB_STORE_ID;
  for (const m of ["lib/kpiStore", "lib/provinceStore", "api/index.js"]) {
    const r = require.resolve(path.join(ROOT, m));
    delete require.cache[r];
  }
  const indexHandler = require(path.join(ROOT, "api/index.js"));
  let status = null, body = "";
  const res = { setHeader() {}, status(c) { status = c; return this; },
                send(b) { body = String(b); }, json() {}, end() {} };
  let err = null;
  try { require("util").types; } catch (e) { /* noop */ }
  return indexHandler({ method: "GET", url: "/", headers: {} }, res)
    .catch((e) => { err = e; })
    .then(() => {
      check("GET / responds when nothing is uploaded", !err && status === 200, err && err.message);
      check("empty state names the outstanding areas", /Awaiting provincial data/.test(body) && /<li>/.test(body));
      check("empty state shows no figures", !/rate_per_100k/.test(body));
      check("rendered empty state declares the tab icons", hasTabIcon(body));
      if (savedTok) process.env.BLOB_READ_WRITE_TOKEN = savedTok;
      if (savedId) process.env.BLOB_STORE_ID = savedId;

      // and the real dashboard still builds from a consolidated dataset
      let html = null, e2 = null;
      try {
        const { buildDashboardHtml } = require(path.join(ROOT, "lib/buildDashboardHtml"));
        html = buildDashboardHtml({ meta: {}, nodes: { REGION: {} } });
      } catch (e) { e2 = e; }
      check("dashboard HTML builds from a consolidated dataset", !e2, e2 && e2.message);
      if (html) {
        check("rendered dashboard declares the tab icons", hasTabIcon(html));
        check("built page has no unreplaced data placeholder", !html.includes("__DATA_JSON__"));
        // Parsing the generated module alone misses syntax errors inside its browser-script strings.
        const scripts = [...html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi)];
        let scriptError = null;
        try {
          for (const [index, script] of scripts.entries()) {
            new (require("vm").Script)(script[1], { filename: `dashboard-inline-${index + 1}.js` });
          }
        } catch (e) { scriptError = e; }
        check("built page's browser scripts have valid JavaScript syntax",
          scripts.length > 0 && !scriptError, scriptError && scriptError.message);
        check("built page's sidebar module registry still lists the Awardee Recognition tab",
          html.includes('key:"awards"'));
        const moduleRegistry = html.match(/const MODULES = (\[[\s\S]*?\n\]);/);
        const publicModules = moduleRegistry
          ? require("vm").runInNewContext(moduleRegistry[1]) : null;
        check("public navigation adds empty Bicol NTP Network after Awardee Recognition",
          !!publicModules && publicModules.map((m) => m.key).join(",") ===
          "cnr,tsr,mn,tpt,screening,lab,target,pict,awards,bicolnetwork");
        // Flipped per "System Scheduling" instruction: the module is event-driven again, gated on an
        // admin-configured activation date/time (see lib/awardsStore.js's getActivationDate/
        // setActivationDate and api/index.js's expandActivation()). Previously this asserted the
        // OPPOSITE - that gating was NOT reachable - back when it had been deliberately removed in
        // favor of always-live standings. isAwardsActiveForCurrentPage() itself still returns true
        // (no gating in effect) whenever no activation date has ever been configured, so a deployment
        // that never sets one behaves exactly as it did while gating was removed.
        check("built page's renderAwards has the activation-gating 'Coming Soon' path reachable again",
          /isAwardsActiveForCurrentPage\(\)\)\{\s*el\.innerHTML\s*=\s*renderAwardsComingSoon/.test(html));
        check("public dashboard has no Excel upload control or file input",
          !/<(?:button|input)\b[^>]*\bid=["'](?:uploadBtn|xlsxUpload)["']/i.test(html));
        const markup = html.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, "");
        check("public dashboard has no Excel upload helper text",
          !markup.includes("Upload New Excel") && !markup.includes("Re-reads Region.xlsx"));
        const adminSource = fs.readFileSync(path.join(ROOT, "api/admin.js"), "utf8");
        check("admin province and reference upload controls remain available",
          adminSource.includes("data-upload-for") && adminSource.includes("/api/reference-upload"));
        check("built page includes the intro splash image", html.includes('id="introImage"'));
        check("built page has no leftover <video> element", !html.includes("<video"));
        check("built page script tags balance",
          (html.match(/<script/g) || []).length === (html.match(/<\/script>/g) || []).length);
        check("built page closes html", html.trim().endsWith("</html>"));
      }
      return continueChecks();
    });
}

function continueChecks() {
// ---------------------------------------------------------------- 7. auth behaves without a secret
// SESSION_SECRET is required at runtime. Verify the failure is a clean 401/500 rather than a crash,
// and that protected endpoints refuse anonymous callers.
{
  const saved = process.env.SESSION_SECRET;
  delete process.env.SESSION_SECRET;
  delete require.cache[require.resolve(path.join(ROOT, "lib/auth"))];
  const auth = require(path.join(ROOT, "lib/auth"));

  // A well-formed cookie forces the code path that reads SESSION_SECRET. It must fail CLOSED -
  // returning false - not throw, because callers invoke isAuthenticated() before their try/catch
  // and an escaping throw becomes a bare 500 with no explanation.
  const wellFormed = (Date.now() + 3600000) + "." + "a".repeat(64);
  let threw = null, verdict = null;
  try { verdict = auth.isAuthenticated({ headers: { cookie: "ntp_admin_session=" + wellFormed } }); }
  catch (e) { threw = e; }
  check("missing SESSION_SECRET does not throw out of isAuthenticated()", !threw, threw && threw.message);
  check("missing SESSION_SECRET denies access (fails closed)", verdict === false, "returned " + verdict);

  // And login must say what is wrong instead of 500-ing anonymously.
  delete require.cache[require.resolve(path.join(ROOT, "api/login.js"))];
  const login = require(path.join(ROOT, "api/login.js"));
  let status = null, body = "";
  const res = { setHeader() {}, status(c) { status = c; return this; }, send(b) { body = String(b); },
                json(b) { body = JSON.stringify(b); }, end() {}, writeHead(c) { status = c; } };
  process.env.ADMIN_PASSWORD = "pw";
  try { login({ method: "POST", url: "/login", headers: {}, body: { password: "pw" } }, res); }
  catch (e) { body = "THREW: " + e.message; }
  check("login explains a missing SESSION_SECRET", status === 500 && /SESSION_SECRET/.test(body), body.slice(0, 90));
  delete process.env.ADMIN_PASSWORD;

  if (saved) process.env.SESSION_SECRET = saved; else process.env.SESSION_SECRET = "test-secret";
  delete require.cache[require.resolve(path.join(ROOT, "lib/auth"))];
  delete require.cache[require.resolve(path.join(ROOT, "api/login.js"))];
}

// ---------------------------------------------------------------- 8. protected endpoints reject anonymous
(async function () {
  process.env.SESSION_SECRET = "test-secret";
  const protectedEndpoints = ["province-upload", "province-data"];
  for (const name of protectedEndpoints) {
    const p = path.join(ROOT, "api", name + ".js");
    if (!fs.existsSync(p)) continue;
    delete require.cache[require.resolve(p)];
    const handler = require(p);
    let status = null, body = null;
    const res = {
      _h: {}, setHeader(k, v) { this._h[k] = v; },
      status(c) { status = c; return this; },
      json(b) { body = b; return this; },
      send(b) { body = b; return this; },
      end() {}, writeHead(c) { status = c; },
    };
    const req = { method: "GET", url: "/api/" + name, headers: {} };
    let err = null;
    try { await handler(req, res); } catch (e) { err = e; }
    check(`api/${name}.js rejects anonymous callers cleanly`,
      !err && (status === 401 || status === 405 || status === 303),
      err ? err.message : "status=" + status);
  }

  report();
})();
}

function report() {
  const pass = results.filter((r) => r[1]).length;
  const fail = results.filter((r) => !r[1]);
  for (const [n, ok, msg] of results) console.log((ok ? "PASS" : "FAIL") + " - " + n + (ok ? "" : "   ->  " + msg));
  console.log("\n" + "=".repeat(64));
  console.log("TOTAL: " + pass + "/" + results.length + " passed");
  console.log(fail.length === 0 ? "\nDEPLOY READINESS: OK" : "\nDEPLOY READINESS: PROBLEMS FOUND");
  process.exitCode = fail.length === 0 ? 0 : 1;
}
