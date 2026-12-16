package channel

// RouteCredential identifies a configured upstream key without storing the key.
type RouteCredential struct {
	UpstreamID            uint
	CredentialFingerprint string
}

// RouteBinding records the actual source selected for a chat request.
type RouteBinding struct {
	RouteID               uint
	UpstreamID            uint
	UpstreamModelID       uint
	Protocol              string
	CredentialFingerprint string
}

func (b RouteBinding) Credential() RouteCredential {
	return RouteCredential{UpstreamID: b.UpstreamID, CredentialFingerprint: b.CredentialFingerprint}
}

// RouteAffinityScope partitions successful selections by user, chat and model.
type RouteAffinityScope struct {
	UserID          uint
	ConversationID  uint
	PlatformModelID uint
}
