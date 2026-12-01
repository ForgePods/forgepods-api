import {
    CopyObjectCommand,
    DeleteObjectsCommand,
    ListObjectsV2Command,
    ListObjectVersionsCommand,
    S3Client,
} from "@aws-sdk/client-s3";
import { z } from "zod";

export function storage(client: S3Client, bucket: string) {
    const prefixFor = (id: string) => "code/" + z.uuid().parse(id) + "/";
    return {
        async hasFiles(id: string) {
            const page = await client.send(new ListObjectsV2Command({ Bucket: bucket, Prefix: prefixFor(id), MaxKeys: 1 }));
            return Boolean(page.Contents?.length);
        },
        async prepare(id: string, starter: string) {
            const prefix = starter.replace(/\/+$/, "") + "/";
            if (!/^[a-zA-Z0-9_-]+(?:\/[a-zA-Z0-9_.-]+)*\/$/.test(prefix) || prefix.startsWith("code/"))
                throw new Error("Invalid template prefix");
            let token: string | undefined;
            let copied = 0;
            do {
                const page = await client.send(
                    new ListObjectsV2Command({ Bucket: bucket, Prefix: prefix, ContinuationToken: token }),
                );
                for (const { Key } of page.Contents ?? []) {
                    if (!Key?.startsWith(prefix) || Key.endsWith("/")) continue;
                    const relative = Key.slice(prefix.length);
                    if (relative.split("/").some((part) => part === "." || part === ".." || !part))
                        throw new Error("Invalid template file");
                    await client.send(
                        new CopyObjectCommand({
                            Bucket: bucket,
                            Key: prefixFor(id) + relative,
                            CopySource: bucket + "/" + Key.split("/").map(encodeURIComponent).join("/"),
                        }),
                    );
                    copied++;
                }
                token = page.NextContinuationToken;
            } while (token);
            if (!copied) throw new Error("Template has no starter files");
        },
        async purge(id: string) {
            const Prefix = prefixFor(id);
            // Include historical versions and deletion markers. Re-read the first page after each deletion.
            for (;;) {
                const page = await client.send(
                    new ListObjectVersionsCommand({ Bucket: bucket, Prefix, MaxKeys: 1000 }),
                );
                const objects = [...(page.Versions ?? []), ...(page.DeleteMarkers ?? [])].map((item) => {
                    if (!item.Key?.startsWith(Prefix)) throw new Error("Unexpected S3 key");
                    return { Key: item.Key, VersionId: item.VersionId };
                });
                if (!objects.length) return;
                const result = await client.send(
                    new DeleteObjectsCommand({ Bucket: bucket, Delete: { Objects: objects, Quiet: true } }),
                );
                if (result.Errors?.length) throw new Error("S3 could not remove all Forge files");
            }
        },
    };
}
