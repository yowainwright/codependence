import { appendFileSync } from "node:fs";

Date.now = () => 1700000000000;
globalThis.fetch = (url) => {
  appendFileSync(process.env.JAVA_REQUEST_LOG, url + "\n");
  const path = "https://repo1.maven.org/maven2/g/a/maven-metadata.xml";
  if (url !== path) throw new Error("Unexpected registry request " + url);
  const status = Number(process.env.JAVA_METADATA_STATUS || 200);
  const versions = "<versions><version>1.0.1</version></versions>";
  const xml =
    "<metadata><groupId>g</groupId><artifactId>a</artifactId><versioning>" +
    versions +
    "</versioning></metadata>";
  return Promise.resolve(new Response(xml, { status }));
};
