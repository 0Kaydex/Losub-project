import fs from "node:fs";

const v = JSON.parse(fs.readFileSync("vercel.json", "utf8"));

const rewrites = [];
for (const r of v.rewrites || []) {
  rewrites.push({ source: r.source, destination: r.destination });
}
// older "routes" format (simple entries only)
for (const r of v.routes || []) {
  if (r.src && r.dest && !r.headers && !r.status) {
    rewrites.push({ source: r.src, destination: r.dest });
  }
}

// keep redirects, but skip ones that point to another domain (e.g. non-www to www)
const redirects = (v.redirects || [])
  .filter((r) => r.destination && !r.destination.startsWith("http"))
  .map((r) => ({
    source: r.source,
    destination: r.destination,
    type: r.permanent === false ? 302 : 301,
  }));

const out = { cleanUrls: v.cleanUrls ?? true, rewrites, redirects };
fs.writeFileSync("serve.json", JSON.stringify(out, null, 2));

console.log(`serve.json written: ${rewrites.length} rewrites, ${redirects.length} redirects`);