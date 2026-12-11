/**
 * налаштування jest:
 *  - ts компілює swc (з декораторами й метаданими для nest)
 *  - @nestjs постачається як esm, тож його теж проганяємо через swc
 *  - unit: *.spec.ts поруч із кодом, без БД
 *  - e2e: test/*.e2e-spec.ts на окремій БД bet_test
 * покриття рахуємо по сервісах, поріг 70 % (з ТЗ)
 */
const swc = [
  '@swc/jest',
  {
    jsc: {
      parser: { syntax: 'typescript', decorators: true },
      transform: { legacyDecorator: true, decoratorMetadata: true },
      target: 'es2023',
    },
    module: { type: 'commonjs' },
  },
];

const common = {
  testEnvironment: 'node',
  transform: { '^.+\\.(t|j|mj)s$': swc },
  transformIgnorePatterns: ['node_modules/(?!(@nestjs)/)'],
  moduleFileExtensions: ['ts', 'js', 'mjs', 'json'],
};

module.exports = {
  projects: [
    { ...common, displayName: 'unit', rootDir: '.', testMatch: ['<rootDir>/src/**/*.spec.ts'] },
    {
      ...common,
      displayName: 'e2e',
      rootDir: '.',
      testMatch: ['<rootDir>/test/**/*.e2e-spec.ts'],
      globalSetup: '<rootDir>/test/global-setup.ts',
      setupFiles: ['<rootDir>/test/env.ts'],
      setupFilesAfterEnv: ['<rootDir>/test/timeout.ts'],
    },
  ],
  collectCoverageFrom: [
    'src/{auth,bets,wallet,responsible,settlement,pricing,payments,admin}/**/*.service.ts',
    'src/payments/payments.module.ts',
    'src/pricing/pricing.algorithm.ts',
    'src/pricing/markets.builder.ts',
    'src/integrations/odds.model.ts',
  ],
  coverageDirectory: 'coverage',
  coverageReporters: ['text-summary', 'text', 'html'],
  coverageThreshold: { global: { lines: 70, statements: 70, functions: 70, branches: 60 } },
};
