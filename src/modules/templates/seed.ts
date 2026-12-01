import { PutObjectCommand, S3Client } from "@aws-sdk/client-s3";
import env from "../../config/env.js";
import db from "../../config/database/prismaClient.js";

const image = process.env.NODE_WORKSPACE_IMAGE;
if (!env.WORKSPACE_S3_BUCKET || !env.AWS_REGION || !image)
    throw new Error("Set the workspace bucket, region and NODE_WORKSPACE_IMAGE before seeding");
const client = new S3Client({ region: env.AWS_REGION });
const prefix = "templates/node-web/v1";
const files = {
    "index.js":
        'import { createServer } from "node:http";\n\ncreateServer((_req, res) => {\n  res.end("Hello from ForgePods!");\n}).listen(3000, "0.0.0.0");\n',
    "package.json":
        JSON.stringify(
            { name: "hello-forge", private: true, type: "module", scripts: { start: "node index.js" } },
            null,
            2,
        ) + "\n",
    "README.md": "# Hello Forge\n\nRun `npm start` in the editor terminal, then open Preview.\n",
};
try {
    for (const [name, Body] of Object.entries(files)) {
        await client.send(
            new PutObjectCommand({ Bucket: env.WORKSPACE_S3_BUCKET, Key: prefix + "/" + name, Body }),
        );
    }
    const data = {
        name: "Node.js web app",
        language: "JavaScript",
        description: "A small web server with live preview",
        s3_prefix: prefix,
        workspace_image: image,
        is_active: true,
    };
    await db.template.upsert({
        where: { slug: "node-web" },
        create: { slug: "node-web", ...data },
        update: data,
    });
} finally {
    client.destroy();
    await db.$disconnect();
}
