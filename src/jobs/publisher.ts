import amqp from "amqplib";

export function publisher(url: string) {
    let connection: Awaited<ReturnType<typeof amqp.connect>> | undefined;
    let channel: Awaited<ReturnType<NonNullable<typeof connection>["createConfirmChannel"]>> | undefined;
    async function close() {
        const current = connection;
        connection = undefined;
        channel = undefined;
        await current?.close().catch(() => {});
    }
    return {
        close,
        async publish(type: string, workspaceId: string, id: string) {
            try {
                if (!channel) {
                    const conn = await amqp.connect(url, { timeout: 5000 });
                    connection = conn;
                    conn.on("error", () => {});
                    conn.once("close", () => {
                        if (connection === conn) {
                            connection = undefined;
                            channel = undefined;
                        }
                    });
                    channel = await conn.createConfirmChannel();
                    channel.on("error", () => {});
                    await channel.assertExchange("workspace.commands", "direct", { durable: true });
                }
                const active = channel;
                // Only one publication is in flight per runner. An unrouted mandatory publication can still be confirmed.
                let returned = false;
                const onReturn = () => {
                    returned = true;
                };
                active.on("return", onReturn);
                try {
                    await new Promise<void>((resolve, reject) => {
                        const timeout = setTimeout(
                            () => reject(new Error("Publisher confirmation timed out")),
                            10_000,
                        );
                        active.publish(
                            "workspace.commands",
                            "workspace.command",
                            Buffer.from(JSON.stringify({ type, workspaceId })),
                            {
                                persistent: true,
                                mandatory: true,
                                messageId: id,
                                contentType: "application/json",
                            },
                            (error) => {
                                clearTimeout(timeout);
                                if (error) reject(error);
                                else resolve();
                            },
                        );
                    });
                    if (returned) throw new Error("Workspace queue has no binding");
                } finally {
                    active.off("return", onReturn);
                }
            } catch (error) {
                await close();
                throw error;
            }
        },
    };
}
