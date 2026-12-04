package channel

import (
	"reflect"
	"testing"
)

func TestChat01DefaultsAndExplicitOverrides(t *testing.T) {
	if got := ResolveDisplayContextWindow(`{}`, Chat01DefaultContextWindow); got != 70_000 {
		t.Fatalf("default window = %d", got)
	}
	if got := ResolveDisplayContextWindow(`{"contextWindow":90000}`, Chat01DefaultContextWindow); got != 90_000 {
		t.Fatalf("overridden window = %d", got)
	}
	if err := ValidateModelCapsOverrides(Chat01DefaultCapabilitiesJSON); err != nil {
		t.Fatal(err)
	}
	if got := ResolveInputModalities(Chat01DefaultCapabilitiesJSON, nil); !reflect.DeepEqual(got.Values, []string{"text", "image", "attachment"}) {
		t.Fatalf("input modalities = %+v", got)
	}
	for _, vendor := range BuiltInModelVendors() {
		if vendor.Key == "chat01" {
			if vendor.Name != "Chat01" || vendor.Icon != "/icons/chat01.jpg" || !vendor.BuiltIn {
				t.Fatalf("Chat01 vendor = %+v", vendor)
			}
			return
		}
	}
	t.Fatal("Chat01 built-in vendor missing")
}
