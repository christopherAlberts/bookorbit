<script setup lang="ts">
import { ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { Lock, Eye, EyeOff } from '@lucide/vue'
import { Button } from '@/components/ui/button'
import { usePrivateLibraryUnlock } from '@/features/auth/composables/usePrivateLibraryUnlock'

const props = defineProps<{
  open: boolean
}>()

const emit = defineEmits<{
  close: []
  unlocked: []
}>()

const { t } = useI18n()
const { unlock } = usePrivateLibraryUnlock()

const password = ref('')
const showPassword = ref(false)
const error = ref<string | null>(null)
const submitting = ref(false)

watch(
  () => props.open,
  (isOpen) => {
    if (isOpen) {
      password.value = ''
      error.value = null
      showPassword.value = false
    }
  },
)

async function handleSubmit() {
  if (!password.value.trim()) {
    error.value = t('library.privateUnlock.passwordRequired')
    return
  }

  submitting.value = true
  error.value = null

  const result = await unlock(password.value)

  submitting.value = false

  if (result.success) {
    emit('unlocked')
    emit('close')
  } else {
    error.value = result.error ?? t('library.privateUnlock.invalidPassword')
  }
}

function handleClose() {
  emit('close')
}

function togglePasswordVisibility() {
  showPassword.value = !showPassword.value
}
</script>

<template>
  <Teleport to="body">
    <div
      v-if="open"
      class="fixed inset-0 z-70 flex items-center justify-center bg-scrim motion-safe:animate-in motion-safe:fade-in-0"
      @click.self="handleClose"
    >
      <div
        class="w-full max-w-sm rounded-xl border border-border bg-card p-6 shadow-lg motion-safe:animate-in motion-safe:zoom-in-95"
        role="dialog"
        aria-modal="true"
        :aria-labelledby="'private-library-unlock-title'"
      >
        <div class="mb-4 flex items-center justify-center">
          <div class="flex size-12 items-center justify-center rounded-full bg-primary/10">
            <Lock :size="24" class="text-primary" />
          </div>
        </div>

        <h2 id="private-library-unlock-title" class="mb-2 text-center text-lg font-semibold text-foreground">
          {{ t('library.privateUnlock.title') }}
        </h2>

        <p class="mb-6 text-center text-sm text-muted-foreground">
          {{ t('library.privateUnlock.description') }}
        </p>

        <form @submit.prevent="handleSubmit">
          <div class="relative mb-4">
            <label for="private-library-password" class="mb-1.5 block text-sm font-medium text-foreground">
              {{ t('library.privateUnlock.passwordLabel') }}
            </label>
            <div class="relative">
              <input
                id="private-library-password"
                v-model="password"
                :type="showPassword ? 'text' : 'password'"
                autocomplete="current-password"
                class="h-10 w-full rounded-lg border border-input bg-background px-3 pe-10 text-sm text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-2 focus:ring-ring"
                :placeholder="t('library.privateUnlock.passwordPlaceholder')"
                :disabled="submitting"
              />
              <button
                type="button"
                class="absolute end-3 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
                :aria-label="showPassword ? t('library.privateUnlock.hidePassword') : t('library.privateUnlock.showPassword')"
                @click="togglePasswordVisibility"
              >
                <EyeOff v-if="showPassword" :size="16" />
                <Eye v-else :size="16" />
              </button>
            </div>
          </div>

          <p v-if="error" class="mb-4 text-center text-sm text-destructive" role="alert">
            {{ error }}
          </p>

          <div class="flex gap-2">
            <Button variant="outline" class="flex-1" type="button" :disabled="submitting" @click="handleClose">
              {{ t('common.cancel') }}
            </Button>
            <Button class="flex-1" type="submit" :disabled="submitting || !password.trim()">
              {{ submitting ? t('library.privateUnlock.unlocking') : t('library.privateUnlock.unlock') }}
            </Button>
          </div>
        </form>

        <p class="mt-4 text-center text-xs text-muted-foreground">
          {{ t('library.privateUnlock.hint') }}
        </p>
      </div>
    </div>
  </Teleport>
</template>
