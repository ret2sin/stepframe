/* Damages the test programs at random and checks that the C engine always answers with a message and never crashes itself.
     node tests/damage.js [seconds] [seed] */
const fs = require("fs"), path = require("path"), { runC } = require("../cvm.js");
const seconds = +process.argv[2] || 60, dir = path.join(__dirname, "c");
let seed = +process.argv[3] || 1;
const random = (n) => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff), (seed >> 8) % n);
const programs = fs.readdirSync(dir).filter((f) => f.endsWith(".c")).map((f) => fs.readFileSync(path.join(dir, f), "utf8"));
const junk = `( ) { } [ ] ; , * & -> . = == ? : int struct return sizeof 0 "x ' #if case while(1) &&L goto ... static typedef enum{ union void "" 1.5e 0x (int) NULL \\ @ L"a" ({ default: else break;`.split(" ");
const word = /\w+|"(?:\\.|[^"\\\n])*"|\s+|[^\s\w]/g, crashes = new Map(), stop = Date.now() + seconds * 1000;
let tried = 0;
while (Date.now() < stop) {
  const t = programs[random(programs.length)].match(word);
  for (let k = 1 + random(3); k > 0; k--) {
    const p = random(t.length), q = random(t.length);
    [
      () => t.splice(p, 1 + random(3)),
      () => t.splice(p, 0, junk[random(junk.length)]),
      () => (t[p] = junk[random(junk.length)]),
      () => ([t[p], t[q]] = [t[q], t[p]]),
      () => t.splice(p, 0, ...t.slice(q, q + random(12))),
      () => (t.length = p + 1),
    ][random(6)]();
  }
  const source = t.join("");
  tried++;
  try { runC(source, "1 2 3\nabc\n", 1500, false, 3); }
  catch (e) { crashes.set(String(e.stack).split("\n").slice(0, 2).join(" "), source); }
}
console.log(`${tried} damaged programs, ${crashes.size} crashes`);
for (const [where, source] of crashes) console.log(where + "\n" + source.slice(0, 300) + "\n");
process.exitCode = crashes.size ? 1 : 0;
