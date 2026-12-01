import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import amqp from "amqplib";
import {
    S3Client,
    CreateBucketCommand,
    DeleteBucketCommand,
    PutObjectCommand,
    GetObjectCommand,
    ListObjectVersionsCommand,
    PutBucketVersioningCommand,
    DeleteObjectCommand,
    DeleteObjectsCommand,
} from "@aws-sdk/client-s3";
import { storage } from "../dist/jobs/storage.js";
import { publisher } from "../dist/jobs/publisher.js";

test(
    "S3 starter copies and prefix-scoped versioned deletion",
    { skip: !process.env.TEST_S3_ENDPOINT },
    async (t) => {
        const endpoint = new URL(process.env.TEST_S3_ENDPOINT);
        assert.ok(["localhost", "127.0.0.1"].includes(endpoint.hostname));
        const client = new S3Client({
            region: "us-east-1",
            endpoint: endpoint.href,
            forcePathStyle: true,
            credentials: { accessKeyId: "testing", secretAccessKey: "testing" },
        });
        const Bucket = "forge-test-" + randomUUID();
        await client.send(new CreateBucketCommand({ Bucket }));
        t.after(async () => {
            const list = await client.send(new ListObjectVersionsCommand({ Bucket }));
            const Objects = [...(list.Versions ?? []), ...(list.DeleteMarkers ?? [])].map(
                ({ Key, VersionId }) => ({ Key, VersionId }),
            );
            if (Objects.length) await client.send(new DeleteObjectsCommand({ Bucket, Delete: { Objects } }));
            await client.send(new DeleteBucketCommand({ Bucket }));
            client.destroy();
        });
        await client.send(
            new PutBucketVersioningCommand({ Bucket, VersioningConfiguration: { Status: "Enabled" } }),
        );
        const id = randomUUID(),
            other = randomUUID(),
            key = "code/" + id + "/dir/index #.js";
        const files = storage(client, Bucket);
        const put = (Key, Body) => client.send(new PutObjectCommand({ Bucket, Key, Body }));
        const read = async (Key) =>
            (await client.send(new GetObjectCommand({ Bucket, Key }))).Body.transformToString();
        await put("templates/node/dir/index #.js", 'console.log("hello")');
        await files.prepare(id, "templates/node/");
        assert.equal(await read(key), 'console.log("hello")');
        await put(key, "replaced");
        await client.send(new DeleteObjectCommand({ Bucket, Key: key }));
        await put("code/" + other + "/index.js", "keep");
        await files.purge(id);
        await files.purge(id);
        const remaining = await client.send(
            new ListObjectVersionsCommand({ Bucket, Prefix: "code/" + id + "/" }),
        );
        assert.equal(remaining.Versions?.length ?? 0, 0);
        assert.equal(remaining.DeleteMarkers?.length ?? 0, 0);
        assert.equal(await read("code/" + other + "/index.js"), "keep");
        await assert.rejects(files.prepare(id, "templates/missing"), /no starter/);
    },
);

test(
    "RabbitMQ delivers the exact durable workspace command",
    { skip: !process.env.TEST_RABBITMQ_URL },
    async (t) => {
        const url = process.env.TEST_RABBITMQ_URL;
        assert.ok(["localhost", "127.0.0.1"].includes(new URL(url).hostname));
        const connection = await amqp.connect(url),
            channel = await connection.createChannel();
        const sender = publisher(url);
        t.after(async () => {
            await sender.close();
            await connection.close();
        });
        await channel.assertExchange("workspace.commands", "direct", { durable: true });
        const { queue } = await channel.assertQueue("", { exclusive: true });
        await channel.bindQueue(queue, "workspace.commands", "workspace.command");
        const workspaceId = randomUUID();
        await sender.publish("START_WORKSPACE", workspaceId, "123");
        const message = await channel.get(queue, { noAck: true });
        assert.ok(message);
        assert.equal(message.properties.deliveryMode, 2);
        assert.deepEqual(JSON.parse(message.content), { type: "START_WORKSPACE", workspaceId });
    },
);
