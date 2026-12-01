export const isWithinSection = (section: string, path: string) =>
  path === section || path.startsWith(`${section}/`);

export const homeRouter = () => "/";

export const learnRouter = () => "/learn";

export const glossaryRouter = () => "/glossary";

export const loreRouter = () => "/lore";

export const promptsRouter = () => "/prompts";

export const skillsRouter = () => "/skills";

export const systemsRouter = () => "/systems";

export const tokenmaxxRouter = () => "/tokenmaxx";

export const changeLogRouter = () => "/log";

export const peersRouter = () => "/resources/peers";

export const agentGuideRouter = () => "/llms.txt";

export const apiDocsRouter = () => "/openapi.json";

export const newsRouter = () => "/news";

export const newsFeedRouter = () => "/news.xml";

export const directoryRouter = () => "/directory";

export const searchRouter = () => "/search";

export const allStarsRouter = () => "/all-stars";

export const allStarsFeedRouter = () => "/all-stars.xml";
