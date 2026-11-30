import { z } from "zod";

export const loginSchema = z.object({
    email: z.string().trim().max(254).pipe(z.email()).transform(email => email.toLowerCase()),
    password: z.string().min(1).max(128),
});

export const registerSchema = loginSchema.extend({
    username: z.string().trim().regex(/^[a-zA-Z0-9_]{3,32}$/),
    password: z.string().min(12).max(128),
});

export type Registration = z.infer<typeof registerSchema>;
export type Login = z.infer<typeof loginSchema>;
