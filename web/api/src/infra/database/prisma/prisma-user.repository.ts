import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import type {
  UserRecord,
  UserRepository,
} from '../../../app/auth/auth.ports.js';
import { PrismaService } from './prisma.service.js';

const userSelect = {
  id: true,
  email: true,
  displayName: true,
  passwordHash: true,
  createdAt: true,
} as const;

@Injectable()
export class PrismaUserRepository implements UserRepository {
  constructor(private readonly prisma: PrismaService) {}

  findById(id: string): Promise<UserRecord | null> {
    return this.prisma.user.findUnique({ where: { id }, select: userSelect });
  }

  findByEmail(email: string): Promise<UserRecord | null> {
    return this.prisma.user.findUnique({
      where: { email },
      select: userSelect,
    });
  }

  async create(input: {
    email: string;
    displayName: string;
    passwordHash: string;
  }): Promise<UserRecord | null> {
    try {
      return await this.prisma.user.create({ data: input, select: userSelect });
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2002'
      )
        return null;
      throw error;
    }
  }

  async hasAnyUser(): Promise<boolean> {
    return (
      (await this.prisma.user.findFirst({ select: { id: true } })) !== null
    );
  }

  createFirst(input: {
    email: string;
    displayName: string;
    passwordHash: string;
  }): Promise<UserRecord | null> {
    return this.prisma.$transaction(async (tx) => {
      // Serializes first sign-ups; released when the transaction ends.
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('karaoke:first-user'))`;
      if (await tx.user.findFirst({ select: { id: true } })) return null;
      return tx.user.create({ data: input, select: userSelect });
    });
  }
}
