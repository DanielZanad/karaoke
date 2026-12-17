import { Global, Module } from '@nestjs/common';
import { PrismaService } from './prisma.service.js';

/** A single Prisma client shared by every feature module. */
@Global()
@Module({ providers: [PrismaService], exports: [PrismaService] })
export class PrismaModule {}
