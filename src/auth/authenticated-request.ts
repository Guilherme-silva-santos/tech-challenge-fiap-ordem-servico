import type { Request } from 'express';

export type AuthenticatedUser = { id: number; isAdmin: boolean };

export type AuthenticatedRequest = Request & {
  user: AuthenticatedUser;
  accessToken: string;
};
