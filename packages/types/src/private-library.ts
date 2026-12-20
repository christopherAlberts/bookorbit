export interface PrivateLibraryUnlockStatus {
  unlocked: boolean;
  hasCustomPassword: boolean;
}

export interface PrivateLibraryUnlockRequest {
  password: string;
}

export interface PrivateLibraryUnlockResponse {
  success: boolean;
  unlocked: boolean;
}

export interface ChangePrivateLibraryPasswordRequest {
  currentPassword: string;
  newPassword: string;
}
