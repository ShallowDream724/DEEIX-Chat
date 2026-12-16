package redis

import (
	"context"
	"encoding/json"
	"fmt"
	"time"

	domainchannel "github.com/DEEIX-AI/DEEIX-Chat/backend/internal/domain/channel"
	goredis "github.com/go-redis/redis/v8"
)

var blockRouteCredentialScript = goredis.NewScript(`
local ttl = tonumber(ARGV[1])
if redis.call('PTTL', KEYS[1]) < ttl then
	redis.call('PSETEX', KEYS[1], ttl, '1')
end
return 1
`)

func (c *channelCache) GetRouteAffinity(ctx context.Context, scope domainchannel.RouteAffinityScope) (domainchannel.RouteBinding, error) {
	var binding domainchannel.RouteBinding
	if c.client == nil {
		return binding, nil
	}
	value, err := c.client.Get(ctx, routeAffinityKey(scope)).Bytes()
	if err == goredis.Nil {
		return binding, nil
	}
	if err != nil {
		return binding, err
	}
	err = json.Unmarshal(value, &binding)
	return binding, err
}

func (c *channelCache) SetRouteAffinity(ctx context.Context, scope domainchannel.RouteAffinityScope, binding domainchannel.RouteBinding, ttl time.Duration) error {
	if c.client == nil {
		return nil
	}
	value, err := json.Marshal(binding)
	if err != nil {
		return err
	}
	return c.client.Set(ctx, routeAffinityKey(scope), value, ttl).Err()
}

func (c *channelCache) GetBlockedRouteCredentials(ctx context.Context, upstreamID uint, fingerprints []string) (map[string]bool, error) {
	if c.client == nil || len(fingerprints) == 0 {
		return nil, nil
	}
	keys := make([]string, len(fingerprints))
	for i, fingerprint := range fingerprints {
		keys[i] = blockedCredentialKey(upstreamID, fingerprint)
	}
	values, err := c.client.MGet(ctx, keys...).Result()
	if err != nil {
		return nil, err
	}
	var blocked map[string]bool
	for i, value := range values {
		if value != nil {
			if blocked == nil {
				blocked = make(map[string]bool)
			}
			blocked[fingerprints[i]] = true
		}
	}
	return blocked, nil
}

func (c *channelCache) BlockRouteCredential(ctx context.Context, credential domainchannel.RouteCredential, ttl time.Duration) error {
	if c.client == nil || ttl <= 0 {
		return nil
	}
	key := blockedCredentialKey(credential.UpstreamID, credential.CredentialFingerprint)
	return blockRouteCredentialScript.Run(ctx, c.client, []string{key}, max(ttl.Milliseconds(), 1)).Err()
}

func routeAffinityKey(scope domainchannel.RouteAffinityScope) string {
	return fmt.Sprintf("llm:affinity:%d:%d:%d", scope.UserID, scope.ConversationID, scope.PlatformModelID)
}

func blockedCredentialKey(upstreamID uint, fingerprint string) string {
	return fmt.Sprintf("llm:u:%d:key_block:%s", upstreamID, fingerprint)
}
