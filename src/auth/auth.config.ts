export const JWT_ACCESS_SECRET_ENV = 'JWT_ACCESS_SECRET';

export class AuthConfig {
  readonly accessSecret: string;

  constructor(env: NodeJS.ProcessEnv = process.env) {
    const secret = env[JWT_ACCESS_SECRET_ENV]?.trim();
    if (!secret) throw new Error(`Defina a env ${JWT_ACCESS_SECRET_ENV}.`);
    this.accessSecret = secret;
  }
}
