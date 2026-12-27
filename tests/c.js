/* Runs every program in tests/c and compares what it prints, and how it ends, with what gcc's version did.
     node tests/c.js            compare with the saved results
     node tests/c.js --update   compile with gcc on Linux and save its results again
   A program's input is in a comment that starts with IN: */
const fs = require("fs"), os = require("os"), path = require("path"), { execFileSync, spawnSync } = require("child_process");
const { runC } = require("../cvm.js");
const dir = path.join(__dirname, "c"), update = process.argv.includes("--update");
let failed = 0;

function withGcc(file, input) {
  const exe = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "stepframe-")), "a.out");
  execFileSync("gcc", ["-std=gnu17", "-w", "-O0", "-fwrapv", "-fno-stack-protector", file, "-o", exe, "-lm"]);
  const r = spawnSync("stdbuf", ["-o0", exe], { input });
  return `${r.stdout.toString("latin1")}|${r.signal || r.status}`;
}

function withStepframe(source, input) {
  let r = runC(source, input, 50000);
  if (r.end?.k === "limit") r = runC(source, input, 3e7, true, 100); // too long to record, so only run it
  if (r.compile != null) return "did not compile: " + r.compile;
  return `${Buffer.from(r.out).toString("latin1")}|${r.end.sig || r.end.c || (r.end.k === "exit" ? 0 : r.end.m)}`;
}

for (const name of fs.readdirSync(dir).filter((f) => f.endsWith(".c"))) {
  const file = path.join(dir, name), saved = file.replace(/\.c$/, ".out"), source = fs.readFileSync(file, "utf8");
  const input = /\/\*IN:([\s\S]*?)\*\//.exec(source)?.[1] ?? "";
  if (update) fs.writeFileSync(saved, withGcc(file, input), "latin1");
  const want = fs.readFileSync(saved, "latin1"), got = withStepframe(source, input);
  if (got === want) { console.log("ok  ", name); continue; }
  failed++;
  const a = want.split("\n"), b = got.split("\n"), i = a.findIndex((line, k) => line !== b[k]);
  console.log(`FAIL ${name}, output line ${i + 1}\n  gcc:       ${JSON.stringify(a[i])}\n  Stepframe: ${JSON.stringify(b[i])}`);
}
console.log(failed ? `${failed} failed` : "all passed");
process.exitCode = failed ? 1 : 0;
