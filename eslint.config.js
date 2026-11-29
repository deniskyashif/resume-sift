export default [
  {
    ignores: [
      'node_modules/',
      'dist/',
      'release/',
      'cache/',
      'runs/',
      'resumes/',
      'public/vendor/',
      'eval/results/',
      'src/assets.gen.js',
    ],
  },
  {
    files: ['**/*.js', '**/*.mjs'],
    rules: {
      curly: ['error', 'all'],
    },
  },
];
