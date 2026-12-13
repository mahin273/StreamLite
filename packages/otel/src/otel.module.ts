import {
  Global,
  Module,
  type DynamicModule,
  type OnApplicationShutdown,
} from '@nestjs/common';
import { APP_INTERCEPTOR } from '@nestjs/core';
import { MetricsController } from './metrics.controller.js';
import { HttpMetricsInterceptor } from './metrics.interceptor.js';
import {
  MetricsRegistry,
  type MetricsRegistryOptions,
} from './metrics.registry.js';

export type OtelMetricsModuleOptions = MetricsRegistryOptions;

@Global()
@Module({})
export class OtelMetricsModule implements OnApplicationShutdown {
  constructor(private readonly metrics: MetricsRegistry) {}

  onApplicationShutdown(): void {
    // Clear prom-client default-metrics timers so Node test runners exit cleanly.
    this.metrics.clear();
  }

  static register(options: OtelMetricsModuleOptions): DynamicModule {
    const registry = new MetricsRegistry(options);

    return {
      module: OtelMetricsModule,
      controllers: [MetricsController],
      providers: [
        { provide: MetricsRegistry, useValue: registry },
        HttpMetricsInterceptor,
        {
          provide: APP_INTERCEPTOR,
          useExisting: HttpMetricsInterceptor,
        },
      ],
      exports: [MetricsRegistry],
    };
  }
}
