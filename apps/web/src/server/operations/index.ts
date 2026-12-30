import {
  getAccount,
  getAccountShell,
  listAccountProjects,
  setAutopilotEmails,
  setAvatar,
} from "./account";
import {
  getAiFirst,
  updateAiFirst,
} from "./ai-first";
import { getAiModelSetting } from "./ai-model-setting";
import {
  getAiModels,
  updateAiModels,
} from "./ai-models";
import {
  createApiReference,
  deleteApiReference,
  getApiReference,
  listApiReferences,
  previewApiReference,
  replaceApiReference,
  syncApiReference,
  updateApiReference,
} from "./api-references";
import { getTryTarget } from "./api-try";
import { getArticleVersion } from "./article-version";
import {
  getArticleLanguageVersion,
  saveArticleLanguageVersion,
} from "./article-versions";
import { askAi } from "./ask-ai";
import {
  getAssistantSettings,
  updateAssistantSettings,
} from "./assistant";
import {
  getAutopilotSettings,
  updateAutopilotSettings,
} from "./autopilot";
import {
  getAutopilotActivity,
  getAutopilotList,
  getAutopilotNotices,
  getAutopilotRecord,
  getAutopilotReviewPath,
  getAutopilotTarget,
} from "./autopilot-pages";
import {
  getBillingSettings,
  unassignPlanLicense,
} from "./billing";
import {
  createBoard,
  deleteBoard,
  feedbackSettings,
  getBoardsPage,
  getFeedbackMenu,
  setBoardOff,
  updateBoard,
} from "./boards";
import {
  getBranding,
  getBrandingBadge,
  updateBranding,
} from "./branding";
import {
  addChangelogPullRequests,
  composeChangelogCover,
  createChangelogEntry,
  deleteChangelogEntry,
  draftChangelogEntry,
  editChangelogSection,
  getChangelogEntry,
  getChangelogStyle,
  getChangelogStyleSettings,
  listChangelog,
  listMissingChanges,
  publishChangelogEntry,
  reactToChangelogEntry,
  removeChangelogPullRequest,
  sendChangelogTest,
  unpublishChangelogEntry,
  updateChangelogEntry,
  updateChangelogStyle,
} from "./changelog";
import {
  createChangelogComment,
  deleteChangelogComment,
  listChangelogComments,
  myChangelogComments,
  updateChangelogComment,
} from "./changelog-comments";
import {
  addPickedPullRequests,
  findChangelogPosts,
  getChangelogAddChanges,
  publishChangelogWithCover,
} from "./changelog-editor";
import {
  getChangelogEditor,
  getNewChangelogEntry,
} from "./changelog-editor-page";
import {
  getPortalChangelog,
  getPortalChangelogByEmail,
  getPortalChangelogEntry,
  getPortalChangelogMenu,
} from "./changelog-portal";
import {
  getWidgetSeen,
  markChangelogSeen,
} from "./changelog-seen";
import {
  addChangelogSubscribers,
  listChangelogSubscribers,
  removeChangelogSubscribers,
  requestChangelogEmails,
} from "./changelog-subscribers";
import { getTeamChangelog } from "./changelog-team";
import {
  getChangelogTranslation,
  saveChangelogTranslation,
} from "./changelog-translations";
import { getCodeChangeButton } from "./code-change-button";
import {
  analyseCodeChange,
  applyCodeChangeAction,
  applyCodeChangeActions,
  dismissCodeChangeAction,
  getCodeChange,
  getCodeChangeTarget,
  listCodeChangeTargets,
  listCodeChanges,
  publishCodeChangeActionNow,
  resumeCodeChanges,
  stopCodeChangeAction,
  undoCodeChangeAction,
} from "./code-changes";
import {
  getCodeChangesTuning,
  getTuningPage,
  updateCodeChangesTuning,
} from "./code-changes-tuning";
import { searchApp } from "./command-menu";
import {
  getCompany,
  setCompanyMembers,
  upsertCompany,
} from "./companies";
import { getConversationActivity } from "./conversation-activity";
import { getConversationPerson } from "./conversation-person";
import {
  createConversation,
  getConversation,
  linkConversationPost,
  listArticlesToInsert,
  listAssignees,
  listConversations,
  listInboxViews,
  markConversationRead,
  replyToConversation,
  retryTranslation,
  startReplyUpload,
  translateReply,
  unlinkConversationPost,
  updateConversation,
} from "./conversations";
import {
  getChangelogCover,
  getChangelogStyleCover,
} from "./covers";
import {
  createComment,
  createPost,
} from "./create";
import {
  getCredits,
  topUpCredits,
} from "./credits";
import {
  getContentActionsPreview,
  getPortalPreview,
} from "./customize";
import type {
  Operation,
  PublicOperation,
} from "./define";
import {
  createApiKey,
  createWebhook,
  deleteWebhook,
  getDevelopersSettings,
  revokeApiKey,
  testWebhook,
} from "./developers";
import {
  getNotificationSettings,
  registerDevice,
  removeDevice,
  updateNotificationSettings,
} from "./devices";
import {
  createArticle,
  createCollection,
  createTab,
  deleteArticle,
  deleteCollection,
  deleteTab,
  discardChanges,
  getArticle,
  getRestoreTakesOut,
  listArticles,
  listCollections,
  listRevisions,
  listTabs,
  publishArticle,
  publishChanges,
  reorderArticle,
  reorderCollection,
  reorderTab,
  restoreArticle,
  searchArticles,
  setArticleLanguageSlug,
  unpublishArticle,
  updateArticle,
  updateCollection,
  updateTab,
} from "./docs";
import { getDocsArticle } from "./docs-article";
import { askDocs } from "./docs-ask";
import { escalateDocs } from "./docs-escalate";
import {
  answerArticle,
  checkDocsLinks,
  dismissDocsGap,
  getBrokenLinks,
  getDocsInsights,
} from "./docs-insights";
import {
  getDocsCollection,
  getDocsHome,
  getDocsTab,
  getNewArticle,
} from "./docs-pages";
import {
  getPortalDocsOperation,
  getPortalDocsPage,
  getPortalDocsSearch,
} from "./docs-portal";
import {
  getCollectionSettings,
  getDocsTree,
} from "./docs-tree";
import {
  getDomain,
  getDomainConnect,
  getDomainPlan,
  removeDomain,
  setDomain,
  verifyDomain,
} from "./domain";
import { updateEmailPreferences } from "./email-preferences";
import {
  downloadExport,
  getExport,
  startExport,
} from "./exports";
import { getFeedbackList } from "./feedback-list";
import {
  disconnectGithub,
  getGithubSettings,
  getIntegrationsSettings,
  listGithubRepositories,
  refreshGithubRepositories,
  setGithubRepository,
} from "./github";
import {
  finishGithubConnect,
  getGithubConnect,
} from "./github-connect";
import {
  getGlossary,
  updateGlossary,
} from "./glossary";
import {
  createGroup,
  deleteGroup,
  getAskingSettings,
  getGroupsSettings,
  getPropertiesSettings,
  listGroups,
  previewGroup,
  suggestGroupValues,
  updateGroup,
} from "./groups";
import { getHome } from "./home";
import { generateImageOperation } from "./images";
import {
  csvMapping,
  getImport,
  getImportSettings,
  startImport,
} from "./imports";
import {
  findPostsToLink,
  getConversationLanguage,
  getInboxList,
  setNewConversationEmails,
} from "./inbox";
import { getInboxConversation } from "./inbox-conversation";
import {
  createInvitation,
  revokeInvitation,
  sendAllInvitations,
  sendInvitation,
} from "./invitations";
import {
  acceptInvitation,
  acceptMyInvitation,
  declineMyInvitation,
  listMyInvitations,
} from "./joining";
import {
  addKnowledgeFile,
  addKnowledgeWebsite,
  listKnowledge,
  readKnowledgeAgain,
  removeKnowledge,
} from "./knowledge";
import {
  getBoardTranslations,
  getCollectionTranslations,
  getDocsHomeTranslations,
  getNavigationTranslations,
  getTabTranslations,
  getWidgetTranslations,
  updateBoardTranslation,
  updateCollectionTranslation,
  updateDocsHomeTranslation,
  updateNavigationTranslation,
  updateTabTranslation,
  updateWidgetTranslation,
} from "./label-translations";
import {
  addLanguage,
  changeLanguage,
  getLanguageSettings,
  getLanguages,
  languageCost,
  removeLanguage,
  retranslateLanguage,
  updateLanguages,
} from "./languages";
import { checkLicense } from "./license";
import { startLicenseCheckout } from "./license-checkout";
import {
  assignPlanLicense,
  claimPlanLicense,
  getAccountLicenses,
  unassignAccountLicense,
} from "./licenses";
import { removeLink } from "./links";
import {
  getInboxLive,
  getWidgetLive,
} from "./live";
import {
  approveComment,
  approvePost,
  mergePost,
  pinComment,
  rejectComment,
  rejectPost,
  updatePost,
} from "./manage";
import {
  deleteProject,
  dismissDuplicate,
  getPortalAccess,
  getProject,
  getSettingsAccess,
  likeComment,
  listDuplicates,
  listTeam,
  setSubscription,
  setVote,
  updateProject,
  updatePropertyFormats,
} from "./more";
import {
  getOfficeHours,
  updateOfficeHours,
} from "./office-hours";
import {
  completePasswordReset,
  requestPasswordReset,
} from "./password-resets";
import {
  getPlan,
  managePlan,
  setBadgeAddOn,
  subscribePlan,
} from "./plan";
import {
  addPortalReaders,
  getAccessSettings,
  getPortal,
  listPortalReaders,
  removePortalReader,
  updatePortal,
} from "./portal";
import {
  getPortalAccount,
  getPortalSignIn,
} from "./portal-account";
import {
  getPortalBoard,
  getPortalFeedback,
} from "./portal-feedback";
import {
  getArticleFile,
  getCardFile,
  getEntryFile,
  getLlmsFile,
  getLlmsFullFile,
  getOperationFile,
  getPostFile,
  getRobotsFile,
  getRssFile,
  getSitemapFile,
} from "./portal-files";
import { getPortalFrame } from "./portal-frame";
import { continueToPortal } from "./portal-handoff";
import { getPortalPost } from "./portal-post";
import { getPortalRoadmap } from "./portal-roadmap";
import { getPortalShell } from "./portal-shell";
import {
  addSampleContent,
  createProject,
  getSampleContent,
  removeSampleContent,
} from "./projects";
import {
  getPost,
  getRoadmap,
  listBoards,
  listComments,
  listPosts,
} from "./read";
import {
  answerReaderArticle,
  askReaderDocs,
  countReaderArticleView,
  escalateReaderDocs,
  logReaderDocsSearch,
  rateReaderDocs,
  searchReaderDocs,
} from "./reader-docs";
import { chooseReaderLanguage } from "./reader-language";
import {
  createRedirect,
  deleteRedirect,
  listRedirects,
  removeImportedRedirects,
} from "./redirects";
import { getReports } from "./reports";
import { getReportsPage } from "./reports-page";
import { getTeamRoadmap } from "./roadmap";
import {
  publishScheduledNow,
  stopScheduled,
} from "./scheduled-updates";
import {
  getArticleScreenshotsStatus,
  getEntryScreenshotsStatus,
} from "./screenshot-status";
import {
  getScreenshotSettings,
  getScreenshotSignInDomains,
  getScreenshots,
  scanScreenshotSignInDomains,
  takeArticleScreenshots,
  takeChangelogScreenshots,
  takeScreenshots,
  testScreenshotSettings,
  updateScreenshotSettings,
} from "./screenshots";
import {
  confirmSignInLink,
  sendSignInLink,
} from "./sign-in-links";
import { similarPosts } from "./similar-posts";
import {
  getSite,
  removeSite,
  setSite,
  verifySite,
} from "./site";
import {
  connectSlack,
  finishSlack,
  getSlackStatus,
  removeSlack,
} from "./slack";
import {
  getSpamSettings,
  listSpamTestMessages,
  trySpamFilter,
  updateSpamSettings,
} from "./spam";
import {
  disableSso,
  getSso,
  rotateSsoSecret,
  updateSso,
} from "./sso";
import {
  checkEmailDomainOperation,
  getEmailDomainConnect,
  getEmailReceiver,
  getInboxSettings,
  getSupportSettings,
  removeEmailDomain,
  setEmailDomain,
  setEmailSender,
  testEmailDomain,
  updateSupportSettings,
} from "./support";
import {
  suggestReply,
  summarizeConversation,
} from "./support-ai";
import {
  createTag,
  deleteTag,
  listTags,
  setPostTags,
  updateTag,
} from "./tags";
import {
  changeTeamRole,
  getProjectShell,
  getSettingsRole,
  getTeamSettings,
  leaveTeam,
  removeTeamMember,
} from "./team";
import {
  getMoveEmails,
  getPostPane,
  getTeamPost,
} from "./team-post";
import {
  getTranslation,
  keepTranslationUpToDate,
  publishTranslation,
  saveTranslation,
  updateTranslationSections,
} from "./translations";
import {
  createUpload,
  finishUpload,
  getUploadStatus,
} from "./uploads";
import { getUsage } from "./usage";
import {
  deleteUser,
  getUser,
  listCompanies,
  listUsers,
  syncUsersOperation,
} from "./users";
import {
  getCompanyPage,
  getUserPage,
  getUsersPage,
} from "./users-page";
import {
  listVerifications,
  resumeVerifyAll,
  settleVerifications,
  verifyAll,
  verifyArticle,
} from "./verify";
import {
  getWidgetPage,
  getWidgetSettings,
  updateWidgetSettings,
} from "./widget";
import {
  askWidgetPerson,
  confirmWidgetCard,
  getWidgetMessages,
  listWidgetMessages,
  markWidgetMessagesSeen,
  sendWidgetMessage,
  startWidgetMessages,
  uploadWidgetAttachment,
  widgetMessagesHere,
} from "./widget-messages";
import {
  appWidgetToken,
  getWidgetIdeaNews,
  listWidgetIdeas,
  myChangelogReactions,
  widgetGuest,
  widgetSignIn,
  widgetSignOut,
} from "./widget-panel";
import {
  getWidgetDocs,
  getWidgetFrame,
  getWidgetHome,
  getWidgetWhatsNew,
} from "./widget-reads";
import {
  createWorkflow,
  deleteWorkflow,
  getWorkflow,
  getWorkflowGroups,
  listWorkflows,
  moveWorkflow,
  updateWorkflow,
} from "./workflows";
export { type Actor, type ApiKeyActor, type Operation, OperationError, type PublicOperation } from "./define";

/**
 * Every operation, as a list of literal types: the tRPC router is typed from it.
 * Not sorted: its order is the API docs', the OpenAPI document's and MCP's tool list's, and `matchOperation` takes the first
 * path that fits. Add an operation beside its group's, not at the end.
 */
export const all = [
  sendSignInLink,
  confirmSignInLink,
  requestPasswordReset,
  completePasswordReset,
  listAccountProjects,
  getAccount,
  getAccountShell,
  getAccountLicenses,
  assignPlanLicense,
  unassignAccountLicense,
  claimPlanLicense,
  createProject,
  addSampleContent,
  removeSampleContent,
  getSampleContent,
  setAvatar,
  setAutopilotEmails,
  getDevelopersSettings,
  createApiKey,
  revokeApiKey,
  createWebhook,
  deleteWebhook,
  testWebhook,
  getProject,
  getSettingsAccess,
  getPortalAccess,
  updateProject,
  deleteProject,
  startExport,
  getExport,
  downloadExport,
  updatePropertyFormats,
  listTeam,
  getProjectShell,
  getSettingsRole,
  getTeamSettings,
  getBillingSettings,
  unassignPlanLicense,
  changeTeamRole,
  removeTeamMember,
  leaveTeam,
  createInvitation,
  sendInvitation,
  sendAllInvitations,
  revokeInvitation,
  listMyInvitations,
  acceptInvitation,
  acceptMyInvitation,
  declineMyInvitation,
  continueToPortal,
  getPortalFeedback,
  getPortalBoard,
  getPortalPost,
  getPortalShell,
  getPortalFrame,
  getPortalSignIn,
  getPortalAccount,
  listInboxViews,
  getInboxList,
  getConversationLanguage,
  setNewConversationEmails,
  getGithubConnect,
  finishGithubConnect,
  connectSlack,
  finishSlack,
  getSlackStatus,
  removeSlack,
  getInboxLive,
  getWidgetLive,
  widgetMessagesHere,
  listWidgetMessages,
  getWidgetMessages,
  markWidgetMessagesSeen,
  startWidgetMessages,
  uploadWidgetAttachment,
  sendWidgetMessage,
  askWidgetPerson,
  confirmWidgetCard,
  widgetGuest,
  widgetSignIn,
  widgetSignOut,
  listWidgetIdeas,
  getWidgetFrame,
  getWidgetHome,
  getWidgetWhatsNew,
  getWidgetDocs,
  getWidgetIdeaNews,
  myChangelogReactions,
  appWidgetToken,
  getCodeChangeButton,
  searchApp,
  getChangelogCover,
  getChangelogStyleCover,
  getEntryScreenshotsStatus,
  getArticleScreenshotsStatus,
  listAssignees,
  listConversations,
  markConversationRead,
  startReplyUpload,
  registerDevice,
  removeDevice,
  getNotificationSettings,
  updateNotificationSettings,
  listArticlesToInsert,
  getConversation,
  getInboxConversation,
  getConversationPerson,
  findPostsToLink,
  getConversationActivity,
  createConversation,
  replyToConversation,
  translateReply,
  retryTranslation,
  updateConversation,
  listWorkflows,
  getWorkflowGroups,
  getWorkflow,
  createWorkflow,
  updateWorkflow,
  moveWorkflow,
  deleteWorkflow,
  linkConversationPost,
  unlinkConversationPost,
  suggestReply,
  summarizeConversation,
  getSpamSettings,
  updateSpamSettings,
  getAiFirst,
  updateAiFirst,
  getOfficeHours,
  updateOfficeHours,
  trySpamFilter,
  listSpamTestMessages,
  getSupportSettings,
  updateSupportSettings,
  setEmailDomain,
  setEmailSender,
  checkEmailDomainOperation,
  removeEmailDomain,
  testEmailDomain,
  getEmailDomainConnect,
  getEmailReceiver,
  getInboxSettings,
  listBoards,
  getRoadmap,
  getTeamRoadmap,
  getPortalRoadmap,
  listChangelog,
  getTeamChangelog,
  getPortalChangelog,
  getPortalChangelogMenu,
  getPortalChangelogEntry,
  getPortalChangelogByEmail,
  getChangelogEntry,
  reactToChangelogEntry,
  listChangelogComments,
  myChangelogComments,
  createChangelogComment,
  updateChangelogComment,
  deleteChangelogComment,
  markChangelogSeen,
  getWidgetSeen,
  createChangelogEntry,
  updateChangelogEntry,
  editChangelogSection,
  getChangelogTranslation,
  saveChangelogTranslation,
  composeChangelogCover,
  generateImageOperation,
  askAi,
  listMissingChanges,
  getChangelogAddChanges,
  addChangelogPullRequests,
  addPickedPullRequests,
  removeChangelogPullRequest,
  draftChangelogEntry,
  findChangelogPosts,
  publishChangelogEntry,
  publishChangelogWithCover,
  getChangelogEditor,
  getNewChangelogEntry,
  sendChangelogTest,
  unpublishChangelogEntry,
  deleteChangelogEntry,
  getChangelogStyle,
  getChangelogStyleSettings,
  updateChangelogStyle,
  listArticles,
  getArticle,
  searchArticles,
  answerArticle,
  askDocs,
  askReaderDocs,
  rateReaderDocs,
  escalateReaderDocs,
  searchReaderDocs,
  logReaderDocsSearch,
  chooseReaderLanguage,
  answerReaderArticle,
  countReaderArticleView,
  escalateDocs,
  getAssistantSettings,
  updateAssistantSettings,
  listKnowledge,
  addKnowledgeWebsite,
  addKnowledgeFile,
  readKnowledgeAgain,
  removeKnowledge,
  getDocsInsights,
  getBrokenLinks,
  checkDocsLinks,
  getDocsTree,
  getCollectionSettings,
  dismissDocsGap,
  getDocsArticle,
  getDocsHome,
  getDocsCollection,
  getPortalDocsPage,
  getPortalDocsOperation,
  getPortalDocsSearch,
  getDocsTab,
  getNewArticle,
  getReports,
  getReportsPage,
  createArticle,
  updateArticle,
  publishArticle,
  setArticleLanguageSlug,
  getTranslation,
  saveTranslation,
  publishTranslation,
  updateTranslationSections,
  keepTranslationUpToDate,
  publishChanges,
  discardChanges,
  unpublishArticle,
  deleteArticle,
  listRevisions,
  restoreArticle,
  getRestoreTakesOut,
  verifyArticle,
  listVerifications,
  settleVerifications,
  verifyAll,
  resumeVerifyAll,
  getArticleVersion,
  getArticleLanguageVersion,
  saveArticleLanguageVersion,
  startImport,
  csvMapping,
  getHome,
  getImport,
  getImportSettings,
  reorderArticle,
  listCollections,
  createCollection,
  updateCollection,
  reorderCollection,
  deleteCollection,
  listTabs,
  createTab,
  updateTab,
  reorderTab,
  deleteTab,
  previewApiReference,
  listApiReferences,
  getTryTarget,
  getApiReference,
  createApiReference,
  updateApiReference,
  replaceApiReference,
  syncApiReference,
  deleteApiReference,
  listGithubRepositories,
  getIntegrationsSettings,
  getGithubSettings,
  setGithubRepository,
  refreshGithubRepositories,
  disconnectGithub,
  listGroups,
  createGroup,
  updateGroup,
  deleteGroup,
  getAskingSettings,
  getGroupsSettings,
  getPropertiesSettings,
  previewGroup,
  suggestGroupValues,
  listUsers,
  listCompanies,
  getCompany,
  getCompanyPage,
  upsertCompany,
  setCompanyMembers,
  getUsersPage,
  getUserPage,
  getUser,
  syncUsersOperation,
  deleteUser,
  listPosts,
  getPost,
  getTeamPost,
  getPostPane,
  getMoveEmails,
  similarPosts,
  listComments,
  createPost,
  createComment,
  updatePost,
  mergePost,
  pinComment,
  approvePost,
  rejectPost,
  approveComment,
  rejectComment,
  setPostTags,
  listTags,
  createTag,
  updateTag,
  deleteTag,
  removeLink,
  listCodeChanges,
  getCodeChange,
  listCodeChangeTargets,
  getCodeChangeTarget,
  analyseCodeChange,
  resumeCodeChanges,
  applyCodeChangeAction,
  applyCodeChangeActions,
  undoCodeChangeAction,
  publishCodeChangeActionNow,
  stopCodeChangeAction,
  publishScheduledNow,
  stopScheduled,
  dismissCodeChangeAction,
  setVote,
  likeComment,
  setSubscription,
  updateEmailPreferences,
  listChangelogSubscribers,
  addChangelogSubscribers,
  removeChangelogSubscribers,
  requestChangelogEmails,
  listDuplicates,
  dismissDuplicate,
  getWidgetSettings,
  getWidgetPage,
  updateWidgetSettings,
  getBranding,
  getBrandingBadge,
  updateBranding,
  checkLicense,
  startLicenseCheckout,
  getUsage,
  getAiModels,
  updateAiModels,
  getAutopilotSettings,
  updateAutopilotSettings,
  getAutopilotList,
  getAutopilotNotices,
  getAutopilotRecord,
  getAutopilotReviewPath,
  getAutopilotActivity,
  getAutopilotTarget,
  getCodeChangesTuning,
  getTuningPage,
  updateCodeChangesTuning,
  getCredits,
  topUpCredits,
  getPlan,
  subscribePlan,
  managePlan,
  setBadgeAddOn,
  getPortal,
  updatePortal,
  getRobotsFile,
  getRssFile,
  getSitemapFile,
  getCardFile,
  getLlmsFile,
  getLlmsFullFile,
  getArticleFile,
  getOperationFile,
  getEntryFile,
  getPostFile,
  listPortalReaders,
  addPortalReaders,
  removePortalReader,
  getAccessSettings,
  getDomain,
  getDomainPlan,
  getDomainConnect,
  setDomain,
  verifyDomain,
  removeDomain,
  getSite,
  setSite,
  verifySite,
  removeSite,
  listRedirects,
  createRedirect,
  deleteRedirect,
  removeImportedRedirects,
  getLanguages,
  updateLanguages,
  getLanguageSettings,
  addLanguage,
  changeLanguage,
  removeLanguage,
  retranslateLanguage,
  languageCost,
  getGlossary,
  updateGlossary,
  getCollectionTranslations,
  updateCollectionTranslation,
  getTabTranslations,
  updateTabTranslation,
  getBoardsPage,
  getFeedbackMenu,
  feedbackSettings,
  getFeedbackList,
  createBoard,
  updateBoard,
  setBoardOff,
  deleteBoard,
  getBoardTranslations,
  updateBoardTranslation,
  getDocsHomeTranslations,
  updateDocsHomeTranslation,
  getNavigationTranslations,
  updateNavigationTranslation,
  getWidgetTranslations,
  updateWidgetTranslation,
  getPortalPreview,
  getContentActionsPreview,
  // Before screenshots.get: /screenshots/settings isn't a run's id.
  getAiModelSetting,
  getScreenshotSettings,
  updateScreenshotSettings,
  testScreenshotSettings,
  getScreenshotSignInDomains,
  scanScreenshotSignInDomains,
  takeScreenshots,
  getScreenshots,
  takeChangelogScreenshots,
  takeArticleScreenshots,
  createUpload,
  finishUpload,
  getUploadStatus,
  getSso,
  rotateSsoSecret,
  disableSso,
  updateSso,
] as const;

/** Every operation, each a tRPC procedure (server/trpc/router.ts). */
export const allOperations: readonly Operation[] = all;

/** The public API's operations, served in REST, MCP and the docs: all but the `internal` ones. */
export const operations: PublicOperation[] = allOperations.filter((operation): operation is PublicOperation => !operation.internal);

/** Every operation's name, e.g. "posts.list". */
export type OperationName = (typeof all)[number]["name"];

/** The operation for a request, with the values from its path (e.g. {number}). */
export function matchOperation(method: string, path: string) {
  for (const operation of operations) {
    if (operation.method !== method) {
      continue;
    }
    const names: string[] = [];
    const pattern = operation.path.replace(/\{(\w+)\}/g, (_, name: string) => {
      names.push(name);
      return "([^/]+)";
    });
    const match = new RegExp(`^${pattern}$`).exec(path);
    if (match) {
      return { operation, params: Object.fromEntries(names.map((name, i) => [name, decodeURIComponent(match[i + 1]!)])) };
    }
  }
  return null;
}

/** MCP tool names allow letters, digits, _ and -: posts.list → posts_list. */
export const toolName = (operation: Operation) => operation.name.replace(".", "_");
