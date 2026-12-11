let currentDeepLinkTopic: string | null = null

export const setCurrentDeepLinkTopic = (topic: string | null) => {
  currentDeepLinkTopic = topic
}

export const getCurrentDeepLinkTopic = () => currentDeepLinkTopic
