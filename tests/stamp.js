/* Browsers keep a copy of each file for a while. index.html therefore asks for the scripts with a stamp made from their contents,
   so a new version of the page never runs with an old copy of them.
   node tests/stamp.js         checks that the stamp is up to date
   node tests/stamp.js write   puts the right stamp in index.html */
const fs = require("fs"),
  path = require("path"),
  root = path.join(__dirname, ".."),
  read = (f) => fs.readFileSync(path.join(root, f), "utf8").replace(/\r\n/g, "\n"),
  hash = require("crypto").createHash("sha256");
for (const f of ["examples.js", "layout.js", "history.js", "app.js", "keys.js", "cvm.js", "pyworker.js", "pytrace.txt"])
  hash.update(f + "\n" + read(f));
const stamp = hash.digest("hex").slice(0, 10),
  page = read("index.html"),
  /* the security policy names the one script that is written into the page itself by its hash */
  inline = require("crypto")
    .createHash("sha256")
    .update(/<script>(.*?)<\/script>/s.exec(page)[1])
    .digest("base64"),
  want = page
    .replace(/<script src="(\w+\.js)[^"]*">/g, `<script src="$1?v=${stamp}">`)
    .replace(/'sha256-[^']*'/, () => `'sha256-${inline}'`);
if (want === page) console.log("stamp is up to date");
else if (process.argv[2] === "write") {
  fs.writeFileSync(path.join(root, "index.html"), want);
  console.log("index.html now has the stamp " + stamp);
} else {
  console.log("FAIL the scripts changed after index.html was stamped. Run: npm run stamp");
  process.exit(1);
}
