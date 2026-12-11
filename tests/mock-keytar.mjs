export default {
  getPassword: async (_service, name) => ['faye', 'ken'].includes(name) ? `test-key-${name}` : null,
  deletePassword: async () => true,
};
