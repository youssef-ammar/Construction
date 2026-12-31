import { randomUUID } from 'node:crypto';
import { Controller, DynamicModule, Get, Module } from '@nestjs/common';
import { APP_FILTER, APP_GUARD, APP_INTERCEPTOR } from '@nestjs/core';
import { JwtModule } from '@nestjs/jwt';
import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';
import { LoggerModule } from 'nestjs-pino';
import { AccessGuard } from './access/access.guard';
import { AmountsInterceptor } from './access/pages';
import { Public } from './access/decorators';
import { CONFIG, Config } from './common/config';
import { Database } from './common/database/database';
import { ErrorFilter } from './common/errors';
import { Mailer } from './common/mail';
import { Storage } from './common/storage';
import { Attachments } from './common/attachments';
import { CompanyMoneyController, MoneyController, MoneyService } from './modules/money/money';
import { PointageController, PointageService } from './modules/hr/pointage';
import { PayrollController, PayrollService } from './modules/payroll/payroll';
import { SuppliersController, SuppliersService } from './modules/suppliers/suppliers';
import { WorksController, WorksService } from './modules/works/works';
import { TreasuryController, TreasuryService } from './modules/treasury/treasury';
import { DailyReportsController, DailyReportsService } from './modules/daily-reports/daily-reports';
import { DashboardController, DashboardService } from './modules/dashboard/dashboard';
import { OverviewController, OverviewService } from './modules/dashboard/overview';
import { EmployeesController, EmployeesService } from './modules/hr/employees';
import { TimeController, TimeService } from './modules/hr/time';
import { PlanningController, PlanningService } from './modules/planning/planning';
import { TasksController, TasksService } from './modules/tasks/tasks';
import { AuditController } from './modules/audit/audit.controller';
import { AuthController } from './modules/auth/auth.controller';
import { AuthService } from './modules/auth/auth.service';
import { OwnCompanies } from './modules/auth/companies';
import { PasswordLinks } from './modules/auth/password-reset';
import { CompanyController, CompanyService } from './modules/company/company';
import { PlatformController, PlatformService } from './modules/platform/platform';
import { ProjectsController } from './modules/projects/projects.controller';
import { ProjectsService } from './modules/projects/projects.service';
import { RolesController, RolesService } from './modules/roles/roles';
import { UsersController } from './modules/users/users.controller';
import { UsersService } from './modules/users/users.service';
import { PushController, PushService } from './modules/push/push';
import { CategoriesController, CategoriesService } from './modules/money/categories';

@Controller('health')
class HealthController {
  constructor(private readonly db: Database) {}

  @Public() @Get()
  async health() {
    await this.db.ping();
    return { status: 'ok' };
  }
}

@Module({})
export class AppModule {
  static register(config: Config): DynamicModule {
    return {
      module: AppModule,
      imports: [
        JwtModule.register({ secret: config.jwtSecret, signOptions: { expiresIn: '15m', algorithm: 'HS256' } }),
        ThrottlerModule.forRoot([{ ttl: 60_000, limit: 300 }]),
        LoggerModule.forRoot({
          pinoHttp: {
            level: process.env.LOG_LEVEL ?? 'info',
            genReqId: () => randomUUID(),
            // Credentials must never reach the logs.
            redact: ['req.headers.authorization', 'req.headers.cookie', 'req.headers["x-erp-proxy-secret"]', 'res.headers["set-cookie"]'],
          },
        }),
      ],
      controllers: [HealthController, AuthController, UsersController, RolesController, CompanyController, ProjectsController, AuditController, PlatformController,
        PlanningController, TasksController, DailyReportsController, EmployeesController, TimeController, DashboardController, MoneyController, CompanyMoneyController, PayrollController, TreasuryController, WorksController, OverviewController, SuppliersController, CategoriesController, PointageController, PushController],
      providers: [
        { provide: CONFIG, useValue: config },
        { provide: APP_GUARD, useClass: ThrottlerGuard },
        { provide: APP_GUARD, useClass: AccessGuard },
        { provide: APP_INTERCEPTOR, useClass: AmountsInterceptor },
        { provide: APP_FILTER, useClass: ErrorFilter },
        Database, Mailer, Storage, PasswordLinks,
        AuthService, OwnCompanies, UsersService, RolesService, CompanyService, ProjectsService, PlatformService,
        Attachments, PlanningService, TasksService, DailyReportsService, EmployeesService, TimeService, DashboardService, MoneyService, PayrollService, TreasuryService, WorksService, OverviewService, SuppliersService, CategoriesService, PointageService, PushService,
      ],
    };
  }
}
