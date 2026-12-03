module.exports = {
  default: {
    requireModule: ['ts-node/register'],
    require: [
      'test/support/setup-env.ts',
      'test/bdd/support/**/*.ts',
      'test/bdd/steps/**/*.ts',
    ],
    paths: ['test/bdd/features/**/*.feature'],
    format: [
      'progress-bar',
      'html:reports/bdd/relatorio.html',
      'json:reports/bdd/relatorio.json',
    ],
    strict: true,
  },
};
