export {
  maxAddresses,
  maxMessages,
  addressIdPattern,
  Address,
  AddressSummary,
  MessageSummary,
  notice,
  ParsedMessage,
  timeoutDetail,
  WaitResult,
  CreateInput,
  WaitInput,
  MailFailure,
  warning,
  createAddressContract,
  listAddressesContract,
  listMessagesContract,
  readMessageContract,
  waitForMessageContract,
  deleteAddressContract,
  contracts,
  type Operations,
  BurnerMail,
  createAddress,
  listAddresses,
  listMessages,
  readMessage,
  waitForMessage,
  deleteAddress,
  capabilities,
  AddressNotFound,
  MessageNotFound,
  MailboxLimitReached,
  MailUnavailable,
  Unauthorized,
  BurnerCaller,
} from "./contracts.js";

export {
  type OwnedAddress,
  type MailboxStorage,
  summary,
  openMailbox,
  type Mailbox,
} from "./mailbox.js";

export {
  mint,
  type Directory,
  operations,
  deliverInbound,
  MemoryInbox,
  memoryBurnerMailLayer,
} from "./store.js";

export {
  rawLimit,
  fieldLimit,
  extractLinks,
  extractCodes,
  InvalidMail,
  parseMail,
} from "./mime.js";

export {
  type ClientOptions,
  httpBurnerMailLayer,
  configuredClient,
} from "./http.js";
