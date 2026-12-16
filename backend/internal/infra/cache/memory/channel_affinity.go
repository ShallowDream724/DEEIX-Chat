package memory

import (
	"context"
	"time"

	domainchannel "github.com/DEEIX-AI/DEEIX-Chat/backend/internal/domain/channel"
)

type expiringRouteAffinity struct {
	binding   domainchannel.RouteBinding
	expiresAt time.Time
}

func (c *Cache) GetRouteAffinity(_ context.Context, scope domainchannel.RouteAffinityScope) (domainchannel.RouteBinding, error) {
	c.mu.Lock()
	defer c.mu.Unlock()
	now := time.Now()
	c.maybeSweepLocked(now)
	if item, ok := c.routeAffinities[scope]; ok && now.Before(item.expiresAt) {
		return item.binding, nil
	}
	delete(c.routeAffinities, scope)
	return domainchannel.RouteBinding{}, nil
}

func (c *Cache) SetRouteAffinity(_ context.Context, scope domainchannel.RouteAffinityScope, binding domainchannel.RouteBinding, ttl time.Duration) error {
	c.mu.Lock()
	defer c.mu.Unlock()
	now := time.Now()
	c.maybeSweepLocked(now)
	c.routeAffinities[scope] = expiringRouteAffinity{binding: binding, expiresAt: now.Add(ttl)}
	return nil
}

func (c *Cache) GetBlockedRouteCredentials(_ context.Context, upstreamID uint, fingerprints []string) (map[string]bool, error) {
	c.mu.Lock()
	defer c.mu.Unlock()
	now := time.Now()
	c.maybeSweepLocked(now)
	var blocked map[string]bool
	for _, fingerprint := range fingerprints {
		credential := domainchannel.RouteCredential{UpstreamID: upstreamID, CredentialFingerprint: fingerprint}
		if now.Before(c.blockedCredentials[credential]) {
			if blocked == nil {
				blocked = make(map[string]bool)
			}
			blocked[fingerprint] = true
		}
	}
	return blocked, nil
}

func (c *Cache) BlockRouteCredential(_ context.Context, credential domainchannel.RouteCredential, ttl time.Duration) error {
	c.mu.Lock()
	defer c.mu.Unlock()
	now := time.Now()
	c.maybeSweepLocked(now)
	if expiry := now.Add(ttl); expiry.After(c.blockedCredentials[credential]) {
		c.blockedCredentials[credential] = expiry
	}
	return nil
}
