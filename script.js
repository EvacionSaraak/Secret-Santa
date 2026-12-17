// ===========================================================================
// Secret Santa Box Picker - Main Application Script
// ===========================================================================
// This is the main application logic. Configuration is in separate files:
// - firebase-integration.js: Firebase database integration and real-time sync
// ===========================================================================

// State management
let currentUserName = '';
let participants = []; // Array of participant names loaded from participants.txt
let boxes = {}; // { boxNumber: { picker: userName, assigned: assignedName } }
let TOTAL_BOXES = 0; // Will be set to participants.length
const selectedParticipantNames = new Set();
let participantSortOrder = 'original'; // Keep box assignments independent of display sorting.

// Admin configuration
const ADMIN_NAME = 'ADMIN'; // Admin has special account and cannot be a participant
const ADMIN_PASSWORD = 'SecretSanta2026RCM'; // Legacy client-side password; publicly visible in source
let isAdmin = false;

// Public welcome-page copy, stored independently from picks in Firebase.
const DEFAULT_WELCOME_CONTENT = Object.freeze({
    icon: '🎁',
    eyebrow: 'The holiday gift exchange',
    title: 'A little Christmas mystery.',
    subtitle: 'One gift. One surprise. Lots of cheer.',
    description: 'Find your name below to discover who you’re gifting to.',
    button: 'Open the gift exchange'
});
let welcomeContent = { ...DEFAULT_WELCOME_CONTENT };
const WELCOME_FIELD_LIMITS = { icon: 16, eyebrow: 100, title: 130, subtitle: 180, description: 250, button: 70 };
function sanitizeWelcomeContent(value) {
    const cleaned = {};
    for (const [key, fallback] of Object.entries(DEFAULT_WELCOME_CONTENT)) {
        const str = typeof value?.[key] === 'string' ? value[key].trim() : '';
        cleaned[key] = (str || fallback).slice(0, WELCOME_FIELD_LIMITS[key]);
    }
    return cleaned;
}
function getMatchingParticipantName(value) {
    const target = String(value || '').trim().replace(/\s+/g, ' ').toLocaleLowerCase();
    return participants.find(name => name.toLocaleLowerCase() === target) || null;
}
function refreshNameSubmitButton() {
    if (!submitNameBtn) return;
    const valid = !!getMatchingParticipantName(userNameInput.value);
    submitNameBtn.disabled = !valid;
    submitNameBtn.setAttribute('aria-disabled', String(!valid));
    document.getElementById('welcomeButtonLabel').textContent =
        valid ? welcomeContent.button : 'Please find your name';
}
function applyWelcomeContent(value) {
    const next = sanitizeWelcomeContent(value);
    if (JSON.stringify(next) === JSON.stringify(welcomeContent)) {
        refreshNameSubmitButton();
        return;
    }
    welcomeContent = next;
    const targets = {
        icon: 'welcomeIcon', eyebrow: 'welcomeEyebrow', title: 'welcomeTitle',
        subtitle: 'welcomeSubtitle', description: 'welcomeDescription'
    };
    for (const [key, id] of Object.entries(targets)) {
        const element = document.getElementById(id);
        if (element) element.textContent = welcomeContent[key];
    }
    refreshNameSubmitButton();
}
function openWelcomeEditor() {
    if (!isAdmin) return;
    for (const key of Object.keys(DEFAULT_WELCOME_CONTENT)) {
        const el = document.getElementById('editWelcome' + key[0].toUpperCase() + key.slice(1));
        if (el) el.value = welcomeContent[key];
    }
    document.getElementById('welcomeEditorStatus').textContent = '';
    document.getElementById('welcomeEditorModal').classList.remove('hidden');
    document.getElementById('editWelcomeIcon').focus();
}
function closeWelcomeEditor() {
    document.getElementById('welcomeEditorModal').classList.add('hidden');
}
async function saveWelcomeEditor(event) {
    event.preventDefault();
    if (!isAdmin || !firebaseInitialized || !database) {
        alert('Administrator access and a Firebase connection are required.');
        return;
    }
    const values = {};
    for (const key of Object.keys(DEFAULT_WELCOME_CONTENT)) {
        const value = document.getElementById('editWelcome' + key[0].toUpperCase() + key.slice(1)).value.trim();
        if (!value || value.length > WELCOME_FIELD_LIMITS[key]) {
            alert('Please check the ' + key + ' field.');
            return;
        }
        values[key] = value;
    }
    const saveBtn = document.getElementById('saveWelcomeEditorBtn');
    const status = document.getElementById('welcomeEditorStatus');
    saveBtn.disabled = true;
    status.textContent = 'Saving...';
    try {
        await database.ref('secretSanta/siteContent/welcome').set(values);
        applyWelcomeContent(values);
        closeWelcomeEditor();
    } catch (error) {
        console.error('Failed to update welcome page:', error);
        status.textContent = 'Save failed: ' + error.message;
    } finally {
        saveBtn.disabled = false;
    }
}

// Connection state
let isConnected = false;

// Box display configuration
const LONG_NAME_THRESHOLD = 15; // Names longer than this will trigger wider box display

// DOM elements
const nameModal = document.getElementById('nameModal');
const changeNameModal = document.getElementById('changeNameModal');
const mainContent = document.getElementById('mainContent');
const userNameInput = document.getElementById('userNameInput');
const changeNameInput = document.getElementById('changeNameInput');
const submitNameBtn = document.getElementById('submitNameBtn');
const submitChangeNameBtn = document.getElementById('submitChangeNameBtn');
const cancelChangeNameBtn = document.getElementById('cancelChangeNameBtn');
const currentUserNameSpan = document.getElementById('currentUserName');
const boxGrid = document.getElementById('boxGrid');
const downloadBtn = document.getElementById('downloadBtn');
const uploadBtn = document.getElementById('uploadBtn');
const uploadInput = document.getElementById('uploadInput');
const clearUsersBtn = document.getElementById('clearUsersBtn');
const scrambleBtn = document.getElementById('scrambleBtn');
const resetRepopulateBtn = document.getElementById('resetRepopulateBtn');
const showParticipantsBtn = document.getElementById('showParticipantsBtn');
const participantsModal = document.getElementById('participantsModal');
const closeParticipantsBtn = document.getElementById('closeParticipantsBtn');
const downloadNonPickersBtn = document.getElementById('downloadNonPickersBtn');
const loadingOverlay = document.getElementById('loadingOverlay');
const connectionStatus = document.getElementById('connectionStatus');
const syncIndicator = document.querySelector('.sync-indicator');
const syncStatus = document.querySelector('.sync-status');

/**
 * Helper function to determine if a box should be hidden from user to prevent self-gifting
 * @param {Object} box - The box object with picker and assigned properties
 * @param {string} userName - The current user's name
 * @param {boolean} isAdminUser - Whether the user is an admin
 * @returns {boolean} True if the box should be hidden from the user, false otherwise
 */
function shouldHideBoxFromUser(box, userName, isAdminUser, boxNumber) {
    if (!box || !userName || isAdminUser) return false;
    // Leave claimed boxes alone; the person's own selection must remain visible.
    if (box.picker) return false;
    // Show every unsafe hypothetical pick as an ordinary 'Claimed' box.
    // The Firebase transaction independently enforces this on fresh state.
    return !canParticipantClaimBox(boxNumber, userName, boxes, participants);
}

/**
 * Helper function to display a box as claimed to regular users
 * @param {HTMLElement} boxElement - The box DOM element
 * @param {HTMLElement} contentDiv - The content div of the box
 * @param {HTMLElement} removeBtn - The remove button element
 */
function displayBoxAsClaimed(boxElement, contentDiv, removeBtn) {
    // Validate DOM elements
    if (!boxElement || !contentDiv) return;
    
    boxElement.classList.add('taken');
    contentDiv.innerHTML = `<div class="box-claimed">Claimed</div>`;
    if (removeBtn) removeBtn.classList.add('hidden');
}

// Block the UI until Firebase and the saved participant identity are verified.
const startupGate = document.getElementById('startupGate');
const startupStatus = document.getElementById('startupStatus');
let startupHandlersReady = false;
function setStartupStatus(message) {
    if (startupStatus) startupStatus.textContent = message;
}
function showStartupError(error) {
    console.error('Secret Santa startup failed:', error);
    setStartupStatus('Unable to verify your saved session.');
    const help = document.getElementById('startupHelp');
    const retry = document.getElementById('startupRetry');
    if (help) {
        help.textContent = error?.message || 'Check your connection and reload.';
        help.classList.remove('hidden');
    }
    if (retry) retry.classList.remove('hidden');
}
function finishStartup() {
    if (startupGate) {
        startupGate.setAttribute('aria-busy', 'false');
        startupGate.classList.add('hidden');
    }
}

// Initialize: do not reveal either application view until verification finishes.
async function init() {
    try {
        if (!startupHandlersReady) {
            const retry = document.getElementById('startupRetry');
            if (retry) retry.addEventListener('click', () => window.location.reload());
            setupEventListeners();
            startupHandlersReady = true;
        }
        setStartupStatus('Loading...');
        initializeFirebase();
        if (!firebaseInitialized || !database) {
            throw new Error('Firebase is unavailable. Check the network and reload.');
        }

        // Anonymous sign-in is needed before reads on projects with auth rules.
        setStartupStatus('Loading...');
        const signedIn = await signInAnonymously();
        if (!signedIn) throw new Error('Firebase authentication failed. Please retry.');

        // Do not trust old local assignments as a session check.
        const initialEvent = (await database.ref('secretSanta').once('value')).val();
        // A saved event is authoritative. Never seed or repair it as a side
        // effect of a participant opening or refreshing the website.
        await loadBoxesFromFirebase(initialEvent);
        applyWelcomeContent(initialEvent?.siteContent?.welcome);
        refreshNameSubmitButton();

        // The DB roster is authoritative. A previous choice is recognized only
        // if the name still exists, regardless of whether they already picked.
        const savedName = localStorage.getItem('secretSantaUserName');
        const existing = savedName && savedName !== ADMIN_NAME
            ? resolveParticipantAlias(savedName, participants, initialEvent?.nameRenames)
            : null;
        if (existing) {
            currentUserName = existing;
            isAdmin = false;
            if (savedName !== existing) localStorage.setItem('secretSantaUserName', existing);
            setStartupStatus('Loading...');
            generateBoxes();
            showMainContent();
        } else {
            // A stored ADMIN label is not proof of administrative authorization.
            if (savedName) localStorage.removeItem('secretSantaUserName');
            currentUserName = '';
            isAdmin = false;
            mainContent.classList.add('hidden');
            nameModal.classList.remove('hidden');
            generateBoxes();
        }
        finishStartup();
    } catch (error) {
        // Fail closed: do not show a possibly stale or partially loaded event.
        nameModal.classList.add('hidden');
        mainContent.classList.add('hidden');
        showStartupError(error);
    }
}

// Helper function to convert name to Camel Case
function toCamelCase(str) {
    return str
        .toLowerCase()
        .split(' ')
        .map(word => word.charAt(0).toUpperCase() + word.slice(1))
        .join(' ');
}

// Escape HTML to prevent XSS
function escapeHtml(unsafe) {
    if (unsafe == null) return '';
    return String(unsafe)
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;")
        .replace(/'/g, "&#039;");
}

// Load the seed file only when a new event is being explicitly initialized.
// Never use a failed seed download as a signal to erase existing participants.
async function loadParticipants() {
    const response = await fetch('data/participants.txt', { cache: 'no-store' });
    if (!response.ok) throw new Error('Unable to load participant seed (HTTP ' + response.status + ').');
    const text = await response.text();
    const parsed = text.split(/\r?\n/)
        .map(name => toCamelCase(name.trim()))
        .filter(Boolean);
    if (!parsed.length || new Set(parsed.map(name => name.toLowerCase())).size !== parsed.length) {
        throw new Error('Participant seed is empty or contains duplicate names. No changes were saved.');
    }
    participants = parsed;
    TOTAL_BOXES = parsed.length;
}

// A page refresh must never initialize, repair, or overwrite an existing
// event. The single authenticated root snapshot from init() is the source of
// truth; missing or mismatched records cause a visible, read-only failure.
async function loadBoxesFromFirebase(initialEvent) {
    if (!firebaseInitialized || !database) {
        throw new Error('Firebase is unavailable. Existing assignments have not been changed.');
    }
    if (initialEvent !== null) {
        const savedParticipants = initialEvent?.metadata?.participants;
        const savedBoxes = initialEvent?.boxes;
        if (!Array.isArray(savedParticipants) || !savedBoxes || typeof savedBoxes !== 'object') {
            throw new Error('Saved event is incomplete. Contact the organizer. No assignments were changed.');
        }
        if (savedParticipants.length !== Object.keys(savedBoxes).length ||
            Number(initialEvent.metadata.totalBoxes) !== savedParticipants.length) {
            throw new Error('Saved participant and box counts do not match. Contact the organizer. No assignments were changed.');
        }
        // Do not normalize names or reorder recipients while loading. These
        // values must remain exactly as they were stored in Firebase.
        participants = [...savedParticipants];
        TOTAL_BOXES = savedParticipants.length;
        boxes = savedBoxes;
        console.log('Loaded existing Secret Santa event without writing to Firebase.');
        return;
    }

    // Truly absent root event: this is the ONLY automatic first-time setup
    // case. A root transaction prevents a stale page from replacing an event
    // initialized by a concurrent visitor.
    await loadParticipants();
    initializeAssignments();
    const seedParticipants = [...participants];
    const seedBoxes = structuredClone(boxes);
    const result = await database.ref('secretSanta').transaction(current => {
        if (current !== null) return; // Another client has created an event.
        return {
            metadata: {
                participants: seedParticipants,
                totalBoxes: seedParticipants.length,
                lastUpdated: new Date().toISOString()
            },
            boxes: seedBoxes
        };
    }, undefined, false);

    if (result.committed) {
        console.log('Initialized a new Secret Santa event (confirmed empty database).');
        return;
    }
    // A concurrent client initialized the event. Read its state without
    // writing anything further. Validate rather than reinitializing.
    const latest = (await database.ref('secretSanta').once('value')).val();
    if (latest === null) throw new Error('Event initialization was interrupted. Please reload.');
    await loadBoxesFromFirebase(latest);
}

// Wrapper function to save state to Firebase with logging
async function saveBoxesToFirebase(actionType = 'state-update', userName = 'system', details = {}) {
    const saveResult = await saveStateToFirebase(boxes, participants, TOTAL_BOXES, actionType);
    
    // Update local state with merged boxes if merge occurred
    if (saveResult.success && saveResult.mergedBoxes) {
        const hadMerge = JSON.stringify(boxes) !== JSON.stringify(saveResult.mergedBoxes);
        boxes = saveResult.mergedBoxes;
        
        // If state was merged with concurrent updates, refresh the display
        if (hadMerge) {
            console.log('🔄 Local state updated with merged data from Firebase');
            updateBoxDisplay();
        }
    }
    
    await logStateChangeToFirebase(actionType, userName, details);
    return saveResult.success;
}

// Initialize random assignments for each box
function initializeAssignments() {
    // Never keep obsolete box IDs when a participant is removed.
    boxes = {};
    // Create a shuffled copy of participants for assignments
    const shuffled = [...participants];
    
    // Fisher-Yates shuffle
    for (let i = shuffled.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
    }
    
    // Assign each box a recipient
    for (let i = 1; i <= TOTAL_BOXES; i++) {
        boxes[i] = {
            picker: '', // Empty until someone picks this box
            assigned: shuffled[i - 1] // Pre-assigned recipient
        };
    }
    
    console.log('🎲 Initialized box assignments:', boxes);
}

function setupEventListeners() {
    submitNameBtn.addEventListener('click', handleNameSubmit);
    userNameInput.addEventListener('input', refreshNameSubmitButton);
    userNameInput.addEventListener('change', refreshNameSubmitButton);
    userNameInput.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' && !e.defaultPrevented && !submitNameBtn.disabled) {
            e.preventDefault();
            handleNameSubmit();
        }
    });
    document.getElementById('editWelcomeContentBtn').addEventListener('click', openWelcomeEditor);
    document.getElementById('cancelWelcomeEditorBtn').addEventListener('click', closeWelcomeEditor);
    document.getElementById('welcomeEditorForm').addEventListener('submit', saveWelcomeEditor);
    refreshNameSubmitButton();
    
    // Setup autocomplete for name input
    setupAutocompleteForInput(userNameInput);
    
    // Setup autocomplete for change name input
    setupAutocompleteForInput(changeNameInput);
    
    // Admin login button in modal
    const adminLoginBtn = document.getElementById('adminLoginBtn');
    if (adminLoginBtn) {
        adminLoginBtn.addEventListener('click', handleAdminLogin);
    }
    
    // Admin login button in main header
    const adminLoginBtnMain = document.getElementById('adminLoginBtnMain');
    if (adminLoginBtnMain) {
        adminLoginBtnMain.addEventListener('click', handleAdminLogin);
    }
    
    // Admin logout button
    const adminLogoutBtn = document.getElementById('adminLogoutBtn');
    if (adminLogoutBtn) {
        adminLogoutBtn.addEventListener('click', handleAdminLogout);
    }
    
    // Change name button
    const changeNameBtn = document.getElementById('changeNameBtn');
    if (changeNameBtn) {
        changeNameBtn.addEventListener('click', handleChangeName);
    }
    
    // Change name modal buttons
    submitChangeNameBtn.addEventListener('click', handleChangeNameSubmit);
    cancelChangeNameBtn.addEventListener('click', () => {
        changeNameModal.classList.add('hidden');
        changeNameInput.value = '';
    });
    changeNameInput.addEventListener('keypress', (e) => {
        if (e.key === 'Enter') handleChangeNameSubmit();
    });
    
    downloadBtn.addEventListener('click', downloadJSON);
    uploadBtn.addEventListener('click', () => uploadInput.click());
    uploadInput.addEventListener('change', handleUpload);
    clearUsersBtn.addEventListener('click', handleClearUsers);
    scrambleBtn.addEventListener('click', handleScramble);
    resetRepopulateBtn.addEventListener('click', handleResetAndRepopulate);
    document.getElementById('auditNamesBoxesBtn').addEventListener('click', auditStoredNamesAndBoxes);
    showParticipantsBtn.addEventListener('click', showParticipants);
    closeParticipantsBtn.addEventListener('click', () => {
        participantsModal.classList.add('hidden');
    });
    
    // Event delegation for dynamically added participant management UI
    const participantsTableContainer = document.getElementById('participantsTableContainer');
    if (participantsTableContainer) {
        participantsTableContainer.addEventListener('click', (e) => {
        if (e.target.closest('#selectAllParticipantsBtn')) {
            participants.forEach(name => selectedParticipantNames.add(name));
            showParticipants();
            return;
        }
        if (e.target.closest('#deselectAllParticipantsBtn')) {
            selectedParticipantNames.clear();
            showParticipants();
            return;
        }
        if (e.target.closest('#deleteSelectedParticipantsBtn')) {
            deleteSelectedParticipants();
            return;
        }

            if (e.target.closest('#toggleBatchAddBtn')) {
                const batch = document.getElementById('batchAddPanel');
                if (batch) {
                    batch.classList.toggle('hidden');
                    e.target.closest('#toggleBatchAddBtn').setAttribute('aria-expanded', String(!batch.classList.contains('hidden')));
                }
                return;
            }
            if (e.target.closest('#batchAddParticipantsBtn')) {
                const input = document.getElementById('batchParticipantsInput');
                if (input && input.value.trim()) batchAddParticipants(input.value);
                return;
            }
            // Handle add participant button clicks
            if (e.target.closest('#addParticipantBtn')) {
                const input = document.getElementById('newParticipantInput');
                if (input) {
                    const newName = input.value.trim();
                    if (newName) {
                        addParticipant(newName);
                        input.value = '';
                    }
                }
            }
        });
        
        participantsTableContainer.addEventListener('change', e => {
            if (e.target.id === 'participantSortOrder') {
                participantSortOrder = e.target.value;
                showParticipants();
                return;
            }
            if (!isAdmin || !e.target.matches('.participant-select-checkbox')) return;
            const name = e.target.getAttribute('data-participant-name');
            if (!participants.includes(name)) return;
            if (e.target.checked) selectedParticipantNames.add(name);
            else selectedParticipantNames.delete(name);
            updateParticipantBulkControls();
        });

        participantsTableContainer.addEventListener('dblclick', e => {
            if (!isAdmin) return;
            const nameCell = e.target.closest('.editable-participant-name');
            if (nameCell) startParticipantNameEdit(nameCell);
        });
        participantsTableContainer.addEventListener('keydown', e => {
            if (!e.target.matches('.participant-rename-input')) return;
            if (e.key === 'Escape') {
                e.preventDefault();
                showParticipants();
            } else if (e.key === 'Enter') {
                e.preventDefault();
                renameParticipant(e.target);
            }
        });

        // Handle Enter key in add participant input
        participantsTableContainer.addEventListener('keypress', (e) => {
            if (e.target.id === 'newParticipantInput' && e.key === 'Enter') {
                const newName = e.target.value.trim();
                if (newName) {
                    addParticipant(newName);
                    e.target.value = '';
                }
            }
        });
    }
    
    if (downloadNonPickersBtn) {
        downloadNonPickersBtn.addEventListener('click', downloadNonPickers);
    }
}

// Autocomplete suggestions stay in normal document flow, so they cannot
// overlap the label, typed text or Continue button.
function setupAutocompleteForInput(input) {
    const container = input.closest('.autocomplete-container');
    if (!container) return;
    const list = document.createElement('div');
    list.className = 'autocomplete-items';
    list.id = 'autocomplete-list-' + input.id;
    list.setAttribute('role', 'listbox');
    container.appendChild(list);
    let active = -1;
    let options = [];
    function close() {
        active = -1;
        options = [];
        list.replaceChildren();
        input.removeAttribute('aria-activedescendant');
    }
    function choose(name) {
        input.value = name;
        close();
        input.dispatchEvent(new Event('input', { bubbles: true }));
        input.focus();
    }
    function render() {
        close();
        const val = input.value.trim().toLocaleLowerCase();
        if (!val) return;
        options = participants.filter(name => name.toLocaleLowerCase().includes(val)).slice(0, 6);
        options.forEach((name, index) => {
            const option = document.createElement('button');
            option.type = 'button';
            option.id = list.id + '-option-' + index;
            option.className = 'autocomplete-item';
            option.setAttribute('role', 'option');
            option.setAttribute('aria-selected', 'false');
            option.textContent = name; // Do not inject participant names as HTML.
            option.addEventListener('mousedown', e => e.preventDefault());
            option.addEventListener('click', () => choose(name));
            list.appendChild(option);
        });
    }
    function focusOption(index) {
        if (!options.length) return;
        active = (index + options.length) % options.length;
        [...list.children].forEach((item, i) => {
            item.classList.toggle('autocomplete-active', i === active);
            item.setAttribute('aria-selected', String(i === active));
        });
        input.setAttribute('aria-activedescendant', list.children[active].id);
    }
    input.addEventListener('input', render);
    input.addEventListener('keydown', e => {
        if (e.key === 'Escape') { close(); return; }
        if (e.key === 'ArrowDown' && options.length) {
            e.preventDefault(); focusOption(active + 1);
        } else if (e.key === 'ArrowUp' && options.length) {
            e.preventDefault(); focusOption(active - 1);
        } else if (e.key === 'Enter' && active >= 0 && options[active]) {
            e.preventDefault(); e.stopPropagation(); choose(options[active]);
        } else if (e.key === 'Tab' && active >= 0 && options[active]) {
            choose(options[active]);
        }
    });
    input.addEventListener('blur', () => {
        // Click handler runs after blur; defer closing to preserve selection.
        setTimeout(close, 150);
    });
}

// Handle admin login with hidden password input
function handleAdminLogin() {
    // Create a password modal
    const passwordModal = document.createElement('div');
    passwordModal.className = 'custom-modal modal-fade-in';
    passwordModal.innerHTML = `
        <div class="modal-dialog modal-dialog-centered">
            <div class="modal-content shadow-lg border-0 rounded-4 overflow-hidden modal-scale-in">
                <div class="modal-header bg-gradient text-white border-0 py-4">
                    <div class="w-100 text-center">
                        <div class="modal-icon-small mb-2">🔐</div>
                        <h5 class="modal-title mb-0 fw-bold">Admin Login</h5>
                    </div>
                </div>
                <div class="modal-body p-4 p-md-5">
                    <p class="text-muted mb-4">Enter your admin password to continue:</p>
                    <div class="mb-4">
                        <label for="adminPasswordInput" class="form-label fw-semibold">
                            <i class="bi bi-key me-2"></i>Password
                        </label>
                        <input type="password" id="adminPasswordInput" class="form-control form-control-lg rounded-3 shadow-sm" placeholder="Enter admin password" autocomplete="off" autofocus />
                    </div>
                </div>
                <div class="modal-footer border-0 bg-light p-4">
                    <button id="adminPasswordSubmit" class="btn btn-primary px-5 rounded-3">
                        <i class="bi bi-check-circle me-2"></i>Login
                    </button>
                    <button id="adminPasswordCancel" class="btn btn-outline-secondary px-4 rounded-3">
                        <i class="bi bi-x-circle me-2"></i>Cancel
                    </button>
                </div>
            </div>
        </div>
    `;
    document.body.appendChild(passwordModal);
    
    const passwordInput = document.getElementById('adminPasswordInput');
    const submitBtn = document.getElementById('adminPasswordSubmit');
    const cancelBtn = document.getElementById('adminPasswordCancel');
    
    const handleSubmit = async () => {
        const password = passwordInput.value;
        if (!password) {
            alert('Please enter a password');
            return;
        }
        
        if (password === ADMIN_PASSWORD) {
            currentUserName = ADMIN_NAME;
            isAdmin = true;
            localStorage.setItem('secretSantaUserName', ADMIN_NAME);
            
            // Sign in anonymously to Firebase
            await signInAnonymously();
            
            document.body.removeChild(passwordModal);
            showMainContent();
        } else {
            alert('Incorrect password!');
            passwordInput.value = '';
            passwordInput.focus();
        }
    };
    
    const handleCancel = () => {
        document.body.removeChild(passwordModal);
    };
    
    submitBtn.addEventListener('click', handleSubmit);
    cancelBtn.addEventListener('click', handleCancel);
    passwordInput.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
            handleSubmit();
        } else if (e.key === 'Escape') {
            handleCancel();
        }
    });
    
    passwordInput.focus();
}

async function handleNameSubmit() {
    if (submitNameBtn.disabled) return;
    const name = userNameInput.value.trim();
    console.log(`📝 Name submit clicked - input value: "${name}"`);
    
    if (name === '') {
        console.log('⚠️ Empty name - showing alert');
        alert('Please select your name from the list');
        return;
    }
    
    // Find closest match in participants list
    const camelCaseName = toCamelCase(name);
    console.log(`🔄 Converted to camel case: "${camelCaseName}"`);
    
    const exactMatch = participants.find(p => p.toLowerCase() === camelCaseName.toLowerCase());
    console.log(`🔍 Searching for exact match in ${participants.length} participants...`);
    
    if (!exactMatch) {
        console.log(`❌ No match found for: "${camelCaseName}"`);
        console.log(`📋 Available participants:`, participants.slice(0, 10));
        alert('Name not found in participants list. Please select from the suggested names.');
        return;
    }
    
    console.log(`✅ Match found: "${exactMatch}"`);
    currentUserName = exactMatch; // Use exact match from participants
    isAdmin = false; // Regular users cannot become admin via normal login
    localStorage.setItem('secretSantaUserName', currentUserName);
    console.log(`💾 Saved to localStorage: "${currentUserName}"`);
    
    // Sign in anonymously to Firebase
    await signInAnonymously();
    
    console.log(`🚀 Showing main content...`);
    showMainContent();
}

function showMainContent() {
    nameModal.classList.add('hidden');
    mainContent.classList.remove('hidden');
    currentUserNameSpan.textContent = currentUserName;
    
    // Show/hide admin controls
    updateAdminControls();
    
    connectToFirebase();
}

function updateAdminControls() {
    const adminActionsDiv = document.querySelector('.admin-actions');
    const adminLoginButtons = document.querySelectorAll('.btn-admin-login');
    const adminLogoutBtn = document.getElementById('adminLogoutBtn');
    
    // Show/hide admin-only actions (Download JSON, Upload JSON, Clear All Users)
    if (adminActionsDiv) {
        if (isAdmin) {
            adminActionsDiv.style.display = 'block';
        } else {
            adminActionsDiv.style.display = 'none';
        }
    }
    
    // Show/hide admin login/logout buttons
    adminLoginButtons.forEach(btn => {
        if (isAdmin) {
            btn.classList.add('hidden');
        } else {
            btn.classList.remove('hidden');
        }
    });
    
    if (adminLogoutBtn) {
        if (isAdmin) {
            adminLogoutBtn.classList.remove('hidden');
        } else {
            adminLogoutBtn.classList.add('hidden');
        }
    }
    
    // Update welcome message to show admin status
    const welcomeMessage = document.getElementById('welcomeMessage');
    const currentUserNameSpan = document.getElementById('currentUserName');
    
    if (currentUserNameSpan) {
        currentUserNameSpan.textContent = currentUserName;
    }
    
    if (isAdmin) {
        // Check if admin badge already exists
        let adminBadge = welcomeMessage.querySelector('.admin-badge');
        if (!adminBadge) {
            adminBadge = document.createElement('span');
            adminBadge.className = 'admin-badge';
            adminBadge.textContent = '👑 Admin';
            currentUserNameSpan.insertAdjacentElement('afterend', adminBadge);
        }
        
        // Re-attach event listener for change name button
        const changeNameBtn = document.getElementById('changeNameBtn');
        if (changeNameBtn) {
            changeNameBtn.addEventListener('click', handleChangeName);
        }
    } else {
        // Remove admin badge if it exists
        const adminBadge = welcomeMessage.querySelector('.admin-badge');
        if (adminBadge) {
            adminBadge.remove();
        }
    }
}

async function handleAdminLogout() {
    if (!isAdmin) return;
    
    if (confirm('Are you sure you want to logout as admin?')) {
        // Clear admin status
        isAdmin = false;
        
        // Clear current user name
        currentUserName = '';
        
        // Remove from localStorage
        localStorage.removeItem('secretSantaUserName');
        
        // Sign out from Firebase
        await signOutAnonymously();
        
        // Disconnect from Firebase
        disconnectFirebase();
        isConnected = false;
        
        // Hide main content and show name modal
        mainContent.classList.add('hidden');
        nameModal.classList.remove('hidden');
        
        // Reset and focus on name input
        userNameInput.value = '';
        userNameInput.focus();
    }
}

function handleChangeName() {
    // Admin cannot change to participant name (ADMIN is special)
    if (isAdmin) {
        alert('Admin account name cannot be changed. ADMIN is a special account for managing the event only.');
        return;
    }
    
    // Regular users can change their names
    // Show change name modal
    changeNameInput.value = '';
    changeNameModal.classList.remove('hidden');
    changeNameInput.focus();
}

async function handleChangeNameSubmit() {
    const newName = changeNameInput.value.trim();
    
    if (!newName) {
        alert('Please select a name from the list.');
        return;
    }
    
    // Validate that the name is in participants list
    const trimmedName = toCamelCase(newName);
    if (!participants.includes(trimmedName)) {
        alert('Please select a valid name from the participants list.');
        return;
    }
    
    if (trimmedName === currentUserName) {
        changeNameModal.classList.add('hidden');
        changeNameInput.value = '';
        return; // No change
    }
    
    // Check if the target name already has a claimed box
    for (let boxNum in boxes) {
        if (boxes[boxNum] && boxes[boxNum].picker === trimmedName) {
            // Silently prevent name change - just close the modal
            changeNameModal.classList.add('hidden');
            changeNameInput.value = '';
            return;
        }
    }
    
    const oldName = currentUserName;
    currentUserName = trimmedName;
    
    // Update localStorage
    localStorage.setItem('secretSantaUserName', currentUserName);
    
    // Sign out and sign in again with new identity
    await signOutAnonymously();
    await signInAnonymously();
    
    // Update display
    currentUserNameSpan.textContent = currentUserName;
    
    // Update admin controls
    updateAdminControls();
    
    // Update all boxes that had the old picker name
    for (let boxNumber in boxes) {
        if (boxes[boxNumber] && boxes[boxNumber].picker === oldName) {
            boxes[boxNumber].picker = currentUserName;
        }
    }
    
    // Save state to Firebase (will sync to all clients via listeners)
    await saveBoxesToFirebase('name-change', currentUserName, {
        oldName: oldName,
        newName: currentUserName
    });
    
    // Update display
    updateBoxDisplay();
    
    // Hide modal
    changeNameModal.classList.add('hidden');
    changeNameInput.value = '';
}

function generateBoxes() {
    boxGrid.innerHTML = '';
    
    for (let i = 1; i <= TOTAL_BOXES; i++) {
        const box = document.createElement('div');
        box.className = 'box';
        box.dataset.boxNumber = i;
        
        const numberDiv = document.createElement('div');
        numberDiv.className = 'box-number';
        numberDiv.textContent = i;
        
        const contentDiv = document.createElement('div');
        contentDiv.className = 'box-content';
        
        box.appendChild(numberDiv);
        box.appendChild(contentDiv);
        box.addEventListener('click', () => handleBoxClick(i));
        
        // Add admin remove button for claimed boxes (always create it, show/hide based on admin status)
        const removeBtn = document.createElement('button');
        removeBtn.className = 'box-remove-btn hidden';
        removeBtn.innerHTML = '×';
        removeBtn.title = 'Remove selection';
        removeBtn.addEventListener('click', (e) => {
            e.stopPropagation(); // Prevent box click
            handleAdminRemove(i);
        });
        box.appendChild(removeBtn);
        
        boxGrid.appendChild(box);
    }
    
    updateBoxDisplay();
}

async function handleBoxClick(boxNumber) {
    // Don't allow selection if disconnected
    if (!isConnected) {
        return;
    }
    
    // Admin cannot select boxes (ADMIN is not a participant)
    if (currentUserName === ADMIN_NAME) {
        alert('Admin account cannot select boxes. Admin is only for managing the event.');
        return;
    }
    
    // Validate user is in participants list before allowing box selection
    if (!participants.includes(currentUserName)) {
        alert('Your name is not in the participants list. Please contact the admin.');
        return;
    }
    
    const box = boxes[boxNumber];
    if (!box) return;
    
    // A pick that would strand anyone else appears indistinguishable from
    // a claimed box, and cannot be clicked by this participant.
    if (shouldHideBoxFromUser(box, currentUserName, isAdmin, boxNumber)) return;
    
    if (box.picker === currentUserName) {
        // User is clicking their own box
        if (isAdmin) {
            // Admin can unpick (though they shouldn't have boxes)
            if (confirm('Do you want to unselect this box?')) {
                // Unselect the box
                boxes[boxNumber].picker = '';
                await saveBoxesToFirebase('unselect-box', currentUserName, { boxNumber });
                updateBoxDisplay();
            }
        } else {
            // Non-admin cannot unpick
            alert('Cannot unpick a box. You already saw who you\'re gifting, it will be unfair to unpick and pick someone else.');
        }
    } else if (!box.picker) {
        // Check if non-admin user already has a box selected
        if (!isAdmin) {
            for (let boxNum in boxes) {
                if (boxes[boxNum] && boxes[boxNum].picker === currentUserName) {
                    alert('You have already selected a box. You cannot change your selection.');
                    return;
                }
            }
        }
        
        // Box is available - show loading state and attempt to claim it
        showBoxLoadingState(boxNumber);
        
        // Use atomic transaction to claim the box (prevents race conditions)
        const claimResult = await claimBoxAtomic(boxNumber, currentUserName);
        
        if (claimResult.success) {
            // Successfully claimed the box
            boxes[boxNumber].picker = currentUserName;
            
            // Log the action
            await logStateChangeToFirebase('select-box', currentUserName, {
                boxNumber,
                assigned: claimResult.assigned
            });
            
            hideBoxLoadingState(boxNumber);
            updateBoxDisplay();
        } else {
            // Failed to claim - someone else got it first
            hideBoxLoadingState(boxNumber);
            
            // Refresh the box state from Firebase to show current picker
            const updatedBox = await loadSingleBoxFromFirebase(boxNumber);
            if (updatedBox) {
                boxes[boxNumber] = updatedBox;
                updateBoxDisplay();
            }
            
            // Show error message to user
            alert(claimResult.message);
        }
    } else {
        // Box is taken by someone else
        if (isAdmin) {
            // Admin can remove the claim
            if (confirm(`This box is selected by ${box.picker}\nAssigned: ${escapeHtml(box.assigned)}\n\nDo you want to remove ${box.picker} from this box?`)) {
                boxes[boxNumber].picker = '';
                await saveBoxesToFirebase('admin-remove-box', currentUserName, {
                    boxNumber,
                    removedUser: box.picker
                });
                updateBoxDisplay();
            }
        } else {
            alert(`This box is already claimed`);
        }
    }
}

async function handleAdminRemove(boxNumber) {
    if (!isAdmin) return;
    
    const box = boxes[boxNumber];
    if (!box || !box.picker) return;
    
    if (confirm(`Remove ${box.picker} from box ${boxNumber}?`)) {
        boxes[boxNumber].picker = '';
        await saveBoxesToFirebase('admin-remove-box', currentUserName, {
            boxNumber,
            removedUser: box.picker
        });
        updateBoxDisplay();
    }
}

function showBoxLoadingState(boxNumber) {
    const boxElement = document.querySelector(`[data-box-number="${boxNumber}"]`);
    if (!boxElement) return;
    
    const contentDiv = boxElement.querySelector('.box-content');
    boxElement.classList.remove('available', 'selected', 'taken');
    boxElement.classList.add('loading');
    contentDiv.innerHTML = `
        <div class="box-loading">
            <div class="spinner-border spinner-border-sm text-primary mb-2" role="status">
                <span class="visually-hidden">Loading...</span>
            </div>
            <div>Claiming box...</div>
        </div>
    `;
}

function hideBoxLoadingState(boxNumber) {
    const boxElement = document.querySelector(`[data-box-number="${boxNumber}"]`);
    if (boxElement) {
        boxElement.classList.remove('loading');
    }
}

function updateBoxDisplay() {
    // A changed roster needs new DOM nodes; repainting existing nodes leaves
    // deleted participants' boxes visible and hides newly added ones.
    if (boxGrid && boxGrid.children.length !== TOTAL_BOXES) {
        generateBoxes();
        return;
    }
    for (let i = 1; i <= TOTAL_BOXES; i++) {
        const boxElement = document.querySelector(`[data-box-number="${i}"]`);
        if (!boxElement) continue;
        
        const contentDiv = boxElement.querySelector('.box-content');
        const removeBtn = boxElement.querySelector('.box-remove-btn');
        const box = boxes[i];
        
        if (!box) continue;
        
        // Reset classes
        boxElement.classList.remove('available', 'selected', 'taken', 'disabled', 'box-wide');
        
        if (box.picker === currentUserName) {
            // User's own box - show who they're assigned to gift
            boxElement.classList.add('selected');
            contentDiv.innerHTML = `
                <div class="box-picker">You picked this!</div>
                <div class="box-assigned">🎁 Gift to: <strong>${escapeHtml(box.assigned)}</strong></div>
            `;
            // Make box wider if name is long
            if (box.assigned && box.assigned.length > LONG_NAME_THRESHOLD) {
                boxElement.classList.add('box-wide');
            }
            if (removeBtn) removeBtn.classList.add('hidden');
        } else if (box.picker) {
            // Box claimed by someone else
            boxElement.classList.add('taken');
            
            if (isAdmin) {
                // Admin sees picker and assignment
                contentDiv.innerHTML = `
                    <div class="box-picker">Picker: ${escapeHtml(box.picker)}</div>
                    <div class="box-assigned">Assigned: ${escapeHtml(box.assigned)}</div>
                `;
                // Make box wider if names are long
                if ((box.picker && box.picker.length > LONG_NAME_THRESHOLD) || (box.assigned && box.assigned.length > LONG_NAME_THRESHOLD)) {
                    boxElement.classList.add('box-wide');
                }
                if (removeBtn) removeBtn.classList.remove('hidden');
            } else {
                // Regular users just see "Claimed"
                displayBoxAsClaimed(boxElement, contentDiv, removeBtn);
            }
        } else if (shouldHideBoxFromUser(box, currentUserName, isAdmin, i)) {
            // Box is assigned to current user - display as claimed to prevent self-gifting
            displayBoxAsClaimed(boxElement, contentDiv, removeBtn);
        } else {
            // Available box
            boxElement.classList.add('available');
            
            if (isAdmin) {
                // Admin sees who will be assigned
                contentDiv.innerHTML = `<div class="box-available">Available<br><small>Assigned: ${escapeHtml(box.assigned)}</small></div>`;
                // Make box wider if name is long
                if (box.assigned && box.assigned.length > LONG_NAME_THRESHOLD) {
                    boxElement.classList.add('box-wide');
                }
            } else {
                contentDiv.innerHTML = `<div class="box-available">Available</div>`;
            }
            if (removeBtn) removeBtn.classList.add('hidden');
        }
        
        // Disable all boxes if not connected
        if (!isConnected) {
            boxElement.classList.add('disabled');
        }
    }
}

// React only to meaningful changes, not to logs or lastUpdated timestamps.
function applyFirebaseEventState(eventState, listenerError) {
    if (!listenerError) applyWelcomeContent(eventState?.siteContent?.welcome);
    if (listenerError) {
        isConnected = false;
        updateSyncStatus(false);
        return;
    }
    if (eventState === null) {
        // A genuinely empty Firebase event must clear stale boxes. During an
        // administrator reset, a new event will arrive in the next update.
        const hadData = TOTAL_BOXES !== 0 || Object.keys(boxes).length !== 0;
        if (!hadData) return;
        participants = [];
        TOTAL_BOXES = 0;
        boxes = {};
        selectedParticipantNames.clear();
        generateBoxes();
        if (!participantsModal.classList.contains('hidden')) showParticipants();
        return;
    }

    const metadata = eventState.metadata;
    const nextBoxes = eventState.boxes || {};
    // When metadata is available it is authoritative. An empty roster remains
    // empty instead of being repopulated from data/participants.txt.
    const nextParticipants = metadata && Array.isArray(metadata.participants)
        ? metadata.participants.map(name => toCamelCase(String(name).trim())).filter(Boolean)
        : (metadata && Number(metadata.totalBoxes) === 0 ? [] : participants);
    const nextCount = nextParticipants.length;
    if (Object.keys(nextBoxes).length !== nextCount) {
        // A partial or older event snapshot should not replace the screen.
        // Wait for the matching roster and box state instead.
        console.warn('Ignoring incomplete event snapshot (roster/box count mismatch)');
        return;
    }

    // Repair previously saved identities when an organizer renames a user
    // while their browser is already open. A rename never revokes the box.
    let identityChanged = false;
    if (!isAdmin && currentUserName) {
        const resolved = resolveParticipantAlias(currentUserName, nextParticipants, eventState.nameRenames);
        if (resolved && resolved !== currentUserName) {
            currentUserName = resolved;
            localStorage.setItem('secretSantaUserName', resolved);
            if (currentUserNameSpan) currentUserNameSpan.textContent = resolved;
            identityChanged = true;
        }
    }
    const rosterChanged = nextCount !== TOTAL_BOXES ||
        JSON.stringify(participants) !== JSON.stringify(nextParticipants);
    const boxesChanged = JSON.stringify(boxes) !== JSON.stringify(nextBoxes);
    if (!rosterChanged && !boxesChanged && !identityChanged) return; // No DOM changes whatsoever.

    participants = nextParticipants;
    TOTAL_BOXES = nextCount;
    boxes = nextBoxes;
    refreshNameSubmitButton();
    if (rosterChanged) {
        for (const name of [...selectedParticipantNames]) {
            if (!participants.includes(name)) selectedParticipantNames.delete(name);
        }
    }
    console.log('Firebase event updated:', { rosterChanged, boxesChanged, total: TOTAL_BOXES });
    if (boxGrid.children.length !== TOTAL_BOXES) generateBoxes();
    else updateBoxDisplay();
    if (!participantsModal.classList.contains('hidden')) showParticipants();
}

function connectToFirebase() {
    showLoadingOverlay('Connecting to Firebase...');
    const subscribed = setupFirebaseListeners(applyFirebaseEventState);
    isConnected = subscribed;
    updateSyncStatus(subscribed);
    hideLoadingOverlay();
    // Synchronize any local roster/box DOM changes without forcing a page reload.
    if (boxGrid.children.length !== TOTAL_BOXES) generateBoxes();
    else updateBoxDisplay();
}


function updateSyncStatus(connected) {
    if (!syncIndicator || !syncStatus) return;
    
    if (connected) {
        syncIndicator.style.color = '#4ade80';
        syncStatus.innerHTML = '<span class="sync-indicator">●</span> Live updates enabled';
    } else {
        syncIndicator.style.color = '#f87171';
        syncStatus.innerHTML = '<span class="sync-indicator">●</span> Disconnected';
    }
}

function downloadJSON() {
    const data = {
        boxes: boxes,
        participants: participants,
        totalBoxes: TOTAL_BOXES,
        timestamp: new Date().toISOString()
    };
    
    const dataStr = JSON.stringify(data, null, 2);
    const blob = new Blob([dataStr], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    
    const a = document.createElement('a');
    a.href = url;
    a.download = `secret-santa-assignments-${new Date().toISOString().split('T')[0]}.json`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
}

// Helper function to get participant's box details
function getParticipantBoxDetails(participantName) {
    for (const [boxNum, box] of Object.entries(boxes)) {
        if (box && box.picker === participantName) {
            return {
                hasPicked: true,
                boxNumber: boxNum,
                giftingTo: box.assigned || '-'
            };
        }
    }
    return {
        hasPicked: false,
        boxNumber: '-',
        giftingTo: '-'
    };
}

// Helper function to sanitize CSV content to prevent formula injection and handle special characters
function sanitizeCSVField(field) {
    let str = String(field);
    
    // Prevent CSV injection by escaping formula characters
    if (str.startsWith('=') || str.startsWith('+') || str.startsWith('-') || str.startsWith('@')) {
        str = `'${str}`;  // Prefix with single quote to prevent formula execution
    }
    
    // Escape quotes by doubling them (CSV standard)
    str = str.replace(/"/g, '""');
    
    return str;
}

// Download list of participants who haven't picked a box
function downloadNonPickers() {
    if (!isAdmin) return;
    
    // Find participants who haven't picked
    const nonPickers = [];
    
    participants.forEach(participant => {
        const details = getParticipantBoxDetails(participant);
        if (!details.hasPicked) {
            nonPickers.push(participant);
        }
    });
    
    if (nonPickers.length === 0) {
        // Nothing to download when all participants have picked
        return;
    }
    
    // Create CSV content with sanitized fields
    const csvContent = 'Name\n' + nonPickers.map(name => `"${sanitizeCSVField(name)}"`).join('\n');
    
    // Create and download the file
    const blob = new Blob([csvContent], { type: 'text/csv' });
    const url = URL.createObjectURL(blob);
    
    const a = document.createElement('a');
    a.href = url;
    a.download = `non-pickers-${new Date().toISOString().split('T')[0]}.csv`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
}

function handleUpload(event) {
    if (!isAdmin) {
        event.target.value = '';
        return;
    }
    
    const file = event.target.files[0];
    if (!file) return;
    
    // Prompt for admin password
    const password = prompt('⚠️ ADMIN PASSWORD REQUIRED\n\nEnter the admin password to upload new box assignments:');
    if (password !== ADMIN_PASSWORD) {
        alert('❌ Incorrect password. Upload cancelled.');
        event.target.value = '';
        return;
    }
    
    // Confirm action
    if (!confirm('⚠️ WARNING: This will replace all current box assignments!\n\nAre you sure you want to continue?')) {
        event.target.value = '';
        return;
    }
    
    const reader = new FileReader();
    reader.onload = async (e) => {
        try {
            const data = JSON.parse(e.target.result);
            
            if (data.boxes && typeof data.boxes === 'object') {
                // Validate the data - check each box entry is either null or has required fields
                const isValid = Object.values(data.boxes).every(box => 
                    box === null || (box && box.hasOwnProperty('picker') && box.hasOwnProperty('assigned'))
                );
                
                if (isValid) {
                    // Update local state and save to Firebase
                    boxes = data.boxes;
                    await saveBoxesToFirebase('upload-boxes', currentUserName, {
                        totalBoxes: Object.keys(boxes).length
                    });
                    updateBoxDisplay();
                    alert('✅ Successfully loaded box assignments!');
                } else {
                    alert('❌ Invalid file format: missing picker or assigned fields');
                }
            } else {
                alert('❌ Invalid file format: missing boxes data');
            }
        } catch (error) {
            alert('❌ Error reading file: ' + error.message);
        }
    };
    reader.readAsText(file);
    
    // Reset input
    event.target.value = '';
}

async function handleClearUsers() {
    if (!isAdmin) return;
    
    // Prompt for admin password
    const password = prompt('⚠️ ADMIN PASSWORD REQUIRED\n\nEnter the admin password to clear all box selections:');
    if (password !== ADMIN_PASSWORD) {
        alert('❌ Incorrect password. Action cancelled.');
        return;
    }
    
    if (!confirm('Are you sure you want to CLEAR ALL BOX SELECTIONS? This will unclaim every box but preserve all participants and gift assignments.\n\nThis is useful for clearing old test data before the real event.')) {
        return;
    }
    
    // Clear all pickers
    for (let boxNum in boxes) {
        if (boxes[boxNum]) {
            boxes[boxNum].picker = '';
        }
    }
    
    // Save to Firebase (will sync to all clients)
    await saveBoxesToFirebase('clear-users', currentUserName, {
        totalCleared: Object.keys(boxes).length
    });
    
    updateBoxDisplay();
    alert('All box selections have been cleared. Participant names and gift assignments are unchanged.');
}

// Handle scramble button - reshuffles box assignments (admin only)
async function handleScramble() {
    if (!isAdmin) return;
    
    // Prompt for admin password
    const password = prompt('⚠️ ADMIN PASSWORD REQUIRED\n\nEnter the admin password to scramble assignments:');
    if (password !== ADMIN_PASSWORD) {
        alert('❌ Incorrect password. Action cancelled.');
        return;
    }
    
    if (!confirm('🔀 SCRAMBLE ASSIGNMENTS\n\nThis will completely re-randomize who is assigned to each box number.\n\n⚠️ WARNING: This will affect EVERYONE\'s assignments!\n\nAre you absolutely sure you want to do this?')) {
        return;
    }
    
    // Create a fresh shuffled list of participants
    const shuffled = [...participants];
    
    // Fisher-Yates shuffle
    for (let i = shuffled.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
    }
    
    // Re-assign each box while keeping who picked it
    for (let i = 1; i <= TOTAL_BOXES; i++) {
        if (boxes[i]) {
            boxes[i].assigned = shuffled[i - 1]; // New assignment
            // Keep the picker as-is
        }
    }
    
    console.log('🔀 Scrambled box assignments:', boxes);
    
    // Save to Firebase with logging (will sync to all clients)
    await saveBoxesToFirebase('scramble-boxes', currentUserName, {
        totalBoxes: TOTAL_BOXES
    });
    
    updateBoxDisplay();
    alert('✅ Box assignments have been scrambled! All users will see the new assignments.');
}

// Handle reset and repopulate button - clears database and creates new boxes (admin only)
async function handleResetAndRepopulate() {
    if (!isAdmin) return;
    
    // Prompt for admin password
    const password = prompt('⚠️ ADMIN PASSWORD REQUIRED\n\nEnter the admin password to reset and repopulate:');
    if (password !== ADMIN_PASSWORD) {
        alert('❌ Incorrect password. Action cancelled.');
        return;
    }
    
    const confirmMessage = '🔄 RESET & REPOPULATE DATABASE\n\n' +
        'This will:\n' +
        '1. Clear the ENTIRE Firebase database\n' +
        '2. Remove all current boxes and assignments\n' +
        '3. Reload participants from participants.txt\n' +
        '4. Create NEW boxes with NEW random assignments\n\n' +
        '⚠️ WARNING: This action CANNOT be undone!\n\n' +
        'Are you absolutely sure you want to do this?';
    
    if (!confirm(confirmMessage)) {
        return;
    }
    
    try {
        showLoadingOverlay('Resetting database...');
        
        // Step 1: Clear the entire Firebase database
        console.log('🗑️ Clearing Firebase database...');
        await clearFirebaseDatabase();
        
        // Step 2: Reload participants from file
        console.log('📂 Reloading participants from file...');
        await loadParticipants();
        console.log(`✅ Reloaded ${participants.length} participants`);
        
        // Step 3: Initialize new assignments (this creates fresh boxes)
        console.log('🎲 Creating new box assignments...');
        initializeAssignments();
        
        // Step 4: Save new state to Firebase
        console.log('💾 Saving new state to Firebase...');
        await saveBoxesToFirebase('reset-repopulate', currentUserName, {
            totalBoxes: TOTAL_BOXES,
            participantsCount: participants.length
        });
        
        // Step 5: Regenerate the box grid
        console.log('📦 Regenerating boxes...');
        generateBoxes();
        
        hideLoadingOverlay();
        alert('✅ Database reset and repopulated successfully!\n\nNew boxes have been created with fresh assignments.');
    } catch (error) {
        console.error('❌ Error during reset and repopulate:', error);
        hideLoadingOverlay();
        alert('❌ Error during reset: ' + error.message);
    }
}

// Display sorting never mutates the stored participant list or any box assignment.
function sortedParticipantNames(names, order) {
    const displayed = [...names];
    if (order === 'az' || order === 'za') {
        displayed.sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base', numeric: true }));
        if (order === 'za') displayed.reverse();
    }
    return displayed;
}

// Show participants list in a modal
function showParticipants() {
    const tableContainer = document.getElementById('participantsTableContainer');
    
    // Track non-pickers for the download button
    const nonPickers = [];
    
    // Add participant management section for admin
    let html = '';
    if (isAdmin) {
        html += '<div class="mb-4 p-3 bg-light rounded">';
        html += '<h6 class="mb-3"><i class="bi bi-person-plus-fill"></i> Manage Participants</h6>';
        html += '<div class="input-group">';
        html += '<input type="text" id="newParticipantInput" class="form-control" placeholder="Enter new participant name..." />';
        html += '<button class="btn btn-success" id="addParticipantBtn"><i class="bi bi-plus-circle"></i> Add Participant</button>';
        html += '</div>';
        html += '<button type="button" class="btn btn-outline-success btn-sm mt-3" id="toggleBatchAddBtn" aria-expanded="false" aria-controls="batchAddPanel"><i class="bi bi-people-fill"></i> Batch Add Participants</button>';
        html += '<div id="batchAddPanel" class="mt-2 hidden">';
        html += '<label class="form-label" for="batchParticipantsInput">Paste names (one per line, or comma-separated)</label>';
        html += '<textarea id="batchParticipantsInput" class="form-control" rows="5" placeholder="Alice Smith&#10;Bob Jones&#10;Carol Davis"></textarea>';
        html += '<button type="button" class="btn btn-success mt-2" id="batchAddParticipantsBtn"><i class="bi bi-person-plus"></i> Add All New Names</button>';
        html += '<p class="small text-muted mt-2">Duplicates already in the list or repeated in your paste are skipped. All box assignments reset once.</p>';
        html += '</div>';
        html += '<small class="text-muted mt-2 d-block"><i class="bi bi-info-circle"></i> Adding or removing participants will reinitialize all box assignments.</small>';
        html += '</div>';
    }
    
    if (isAdmin) {
        html += '<div class="d-flex flex-wrap align-items-center gap-2 mb-3" role="group" aria-label="Participant bulk actions">';
        html += '<button type="button" class="btn btn-outline-primary btn-sm" id="selectAllParticipantsBtn"><i class="bi bi-check2-square"></i> Select All</button>';
        html += '<button type="button" class="btn btn-outline-secondary btn-sm" id="deselectAllParticipantsBtn"><i class="bi bi-square"></i> Deselect All</button>';
        html += '<button type="button" class="btn btn-danger btn-sm" id="deleteSelectedParticipantsBtn" disabled><i class="bi bi-trash"></i> Delete Selected</button>';
        html += '<span class="ms-auto small text-muted" id="selectedParticipantsCount" aria-live="polite">0 selected</span>';
        html += '</div>';
    }

    html += '<div class="d-flex align-items-center gap-2 mb-2">';
    html += '<label for="participantSortOrder" class="small mb-0">Sort names:</label>';
    html += '<select id="participantSortOrder" class="form-select form-select-sm" style="max-width: 210px">';
    html += '<option value="original"' + (participantSortOrder === 'original' ? ' selected' : '') + '>Original order</option>';
    html += '<option value="az"' + (participantSortOrder === 'az' ? ' selected' : '') + '>Alphabetical (A–Z)</option>';
    html += '<option value="za"' + (participantSortOrder === 'za' ? ' selected' : '') + '>Alphabetical (Z–A)</option>';
    html += '</select></div>';
    if (isAdmin) html += '<p class="small text-muted mb-2">Double-click a participant name to edit it. Press Enter to save or Escape to cancel. Existing picks are preserved.</p>';

    // Create Bootstrap table
    html += '<table class="table table-striped table-hover">';
    html += '<thead class="table-light"><tr>';
    if (isAdmin) html += '<th scope="col" class="text-center">Select</th>';
    html += '<th scope="col" class="text-center">#</th>';
    html += '<th scope="col">Participant Name</th>';
    
    if (isAdmin) {
        html += '<th scope="col" class="text-center">Box Picked</th>';
        html += '<th scope="col">Gifting To</th>';
        html += '<th scope="col" class="text-center">Status</th>';
    }
    
    html += '</tr></thead><tbody>';
    
    const displayedParticipants = sortedParticipantNames(participants, participantSortOrder);
    displayedParticipants.forEach((participant, index) => {
        // Get participant's box details
        const details = getParticipantBoxDetails(participant);
        
        // Track non-pickers for admin
        if (isAdmin && !details.hasPicked) {
            nonPickers.push(participant);
        }
        
        // Highlight row for non-pickers in admin view
        const rowClass = isAdmin && !details.hasPicked ? 'table-warning' : '';
        html += `<tr class="${rowClass}">`;
        if (isAdmin) {
            const checked = selectedParticipantNames.has(participant) ? ' checked' : '';
            html += `<td class="text-center"><input type="checkbox" class="form-check-input participant-select-checkbox" data-participant-name="${escapeHtml(participant)}" aria-label="Select ${escapeHtml(participant)}"${checked}></td>`;
        }
        html += `<td class="text-center">${index + 1}</td>`;
        html += isAdmin
            ? `<td class="editable-participant-name" data-participant-name="${escapeHtml(participant)}" title="Double-click to rename" tabindex="0">${escapeHtml(participant)}</td>`
            : `<td>${escapeHtml(participant)}</td>`;
        
        if (isAdmin) {
            html += `<td class="text-center"><span class="badge ${details.boxNumber === '-' ? 'bg-secondary' : 'bg-primary'}">${escapeHtml(details.boxNumber)}</span></td>`;
            html += `<td>${escapeHtml(details.giftingTo)}</td>`;
            html += '<td class="text-center">';
            if (details.hasPicked) {
                html += '<span class="badge bg-success" aria-label="Picked"><i class="bi bi-check-circle" aria-hidden="true"></i> Picked</span>';
            } else {
                html += '<span class="badge bg-warning text-dark" aria-label="Not Picked"><i class="bi bi-exclamation-circle" aria-hidden="true"></i> Not Picked</span>';
            }
            html += '</td>';
        }
        
        html += '</tr>';
    });
    
    html += '</tbody></table>';
    
    if (!isAdmin) {
        html += '<div class="alert alert-info mt-3" role="alert"><small><i class="bi bi-info-circle"></i> As a participant, you can only see the list of names. Admin can see who picked which box and assignments.</small></div>';
    } else if (nonPickers.length > 0) {
        html += `<div class="alert alert-warning mt-3" role="alert">`;
        html += `<i class="bi bi-exclamation-triangle"></i> <strong>${nonPickers.length} participant(s) haven't picked a box yet.</strong>`;
        html += `<br><small>Highlighted rows show participants who haven't made their selection.</small>`;
        html += `</div>`;
    } else {
        html += '<div class="alert alert-success mt-3" role="alert"><i class="bi bi-check-circle"></i> <strong>All participants have picked their boxes!</strong></div>';
    }
    
    tableContainer.innerHTML = html;
    updateParticipantBulkControls();
    
    // Show/hide download button for admin
    if (downloadNonPickersBtn) {
        if (isAdmin && nonPickers.length > 0) {
            downloadNonPickersBtn.classList.remove('hidden');
        } else {
            downloadNonPickersBtn.classList.add('hidden');
        }
    }
    
    participantsModal.classList.remove('hidden');
}

function updateParticipantBulkControls() {
    if (!isAdmin) return;
    for (const name of [...selectedParticipantNames]) {
        if (!participants.includes(name)) selectedParticipantNames.delete(name);
    }
    const count = selectedParticipantNames.size;
    const label = document.getElementById('selectedParticipantsCount');
    const button = document.getElementById('deleteSelectedParticipantsBtn');
    if (label) label.textContent = count + ' selected';
    if (button) {
        button.disabled = count === 0;
        button.innerHTML = '<i class="bi bi-trash"></i> Delete Selected' + (count ? ' (' + count + ')' : '');
    }
}

async function deleteSelectedParticipants() {
    if (!isAdmin || !selectedParticipantNames.size) return;
    const names = participants.filter(name => selectedParticipantNames.has(name));
    if (!names.length) return;
    const previouslyPicked = names.filter(name => getParticipantBoxDetails(name).hasPicked).length;
    const warning = 'Delete ' + names.length + ' selected participant(s)?' +
        (previouslyPicked ? '\n\n' + previouslyPicked + ' selected participant(s) have already picked a box.' : '') +
        '\n\nAll existing box selections will be cleared and all remaining assignments regenerated. This cannot be undone.';
    if (!confirm(warning)) return;
    const actionButton = document.getElementById('deleteSelectedParticipantsBtn');
    if (actionButton) actionButton.disabled = true;
    const priorParticipants = [...participants], priorBoxes = structuredClone(boxes);
    try {
        const removed = new Set(names);
        participants = participants.filter(name => !removed.has(name));
        TOTAL_BOXES = participants.length;
        boxes = {};
        initializeAssignments();
        const success = await saveBoxesToFirebase('remove-participant', currentUserName, {
            participantNames: names, totalParticipants: TOTAL_BOXES, bulk: true
        });
        if (!success) throw new Error('Firebase did not confirm the update');
        selectedParticipantNames.clear();
        updateBoxDisplay();
        showParticipants();
        alert(names.length + ' participants deleted. Remaining assignments have been regenerated.');
    } catch (error) {
        participants = priorParticipants;
        TOTAL_BOXES = priorParticipants.length;
        boxes = priorBoxes;
        console.error('Unable to delete selected participants', error);
        updateBoxDisplay();
        showParticipants();
        alert('Deletion failed: ' + error.message);
    }
}

// Read-only validation of the currently stored event. Names are DATA, not keys:
// dots, apostrophes, brackets, hash signs and slashes are valid in names.
function inspectEventNameData(event) {
    const issues = [];
    const roster = Array.isArray(event?.metadata?.participants) ? event.metadata.participants : [];
    const savedBoxes = event?.boxes || {};
    const rosterSet = new Set(roster);
    const seen = new Set();
    roster.forEach((name,index) => {
        if (typeof name !== 'string' || !name.trim()) {
            issues.push('Participant #' + (index + 1) + ' has a blank or invalid name');
            return;
        }
        const key=name.toLocaleLowerCase();
        if (seen.has(key)) issues.push('Duplicate participant: ' + name);
        seen.add(key);
    });
    if (Object.keys(savedBoxes).length !== roster.length) {
        issues.push('Participant count (' + roster.length + ') differs from box count (' + Object.keys(savedBoxes).length + ')');
    }
    const pickerSeen = new Set();
    for (const [boxNumber,box] of Object.entries(savedBoxes)) {
        if (!/^[1-9]\d*$/.test(boxNumber)) issues.push('Unusual box identifier: ' + boxNumber);
        if (!box || typeof box !== 'object') {issues.push('Invalid box record #' + boxNumber);continue;}
        if (!rosterSet.has(box.assigned)) issues.push('Box ' + boxNumber + ' has an unknown recipient');
        if (box.picker) {
            if (!rosterSet.has(box.picker)) issues.push('Box ' + boxNumber + ' has an unknown picker');
            if (pickerSeen.has(box.picker)) issues.push('Multiple boxes picked by ' + box.picker);
            pickerSeen.add(box.picker);
            if (box.picker === box.assigned) issues.push('Box ' + boxNumber + ' is a self-assignment');
        }
    }
    // Check the only place participant names have historically been used as
    // Firebase path keys. Values can contain arbitrary punctuation safely.
    for (const aliasKey of Object.keys(event?.nameRenames || {})) {
        if (/[.#$\/\[\]]/.test(aliasKey)) issues.push('Invalid legacy alias key detected');
    }
    return issues;
}

async function auditStoredNamesAndBoxes() {
    if (!isAdmin || !firebaseInitialized || !database) return;
    const button = document.getElementById('auditNamesBoxesBtn');
    if (button) button.disabled = true;
    try {
        const snapshot = await database.ref('secretSanta').once('value');
        const issues = inspectEventNameData(snapshot.val());
        alert(issues.length
            ? 'Name and box audit found ' + issues.length + ' potential issue(s):\n\n' + issues.slice(0,20).join('\n') +
              (issues.length > 20 ? '\n...more issues omitted.' : '') +
              '\n\nNo data was changed.'
            : 'Name and box audit passed.\n\nParticipant names and existing box assignments were left unchanged.');
    } catch (error) {
        alert('Could not read Firebase for the audit: ' + error.message);
    } finally {
        if (button) button.disabled = false;
    }
}

// Renames are identity changes, not new gift assignments.
// Firebase Realtime Database object keys cannot include . # $ / [ ].
// Encode every Unicode code point as hex, separated by underscores, so
// any participant name is safe as a rename-history key.
function participantAliasKey(name) {
    return 'n_' + Array.from(String(name || '').toLocaleLowerCase(),
        char => char.codePointAt(0).toString(16)).join('_');
}

function resolveParticipantAlias(name, roster, aliases) {
    let current = String(name || '');
    const visited = new Set();
    for (let i = 0; i < 40 && current; i++) {
        const match = roster.find(p => p.toLowerCase() === current.toLowerCase());
        if (match) return match;
        const aliasKey = current.toLowerCase();
        if (visited.has(aliasKey)) break;
        visited.add(aliasKey);
        // Check the new safe encoding first, then any legacy plain-name key
        // (for renames created before this fix).
        current = aliases?.[participantAliasKey(aliasKey)] || aliases?.[aliasKey] || '';
    }
    return null;
}

function startParticipantNameEdit(cell) {
    if (!isAdmin || cell.querySelector('input')) return;
    const originalName = cell.dataset.participantName;
    if (!participants.includes(originalName)) return;
    const input = document.createElement('input');
    input.type = 'text';
    input.maxLength = 80;
    input.className = 'form-control form-control-sm participant-rename-input';
    input.setAttribute('aria-label', 'Rename ' + originalName);
    input.dataset.originalName = originalName;
    input.value = originalName;
    cell.replaceChildren(input);
    input.focus();
    input.select();
}

async function renameParticipant(input) {
    if (!isAdmin || input.disabled) return;
    const original = input.dataset.originalName;
    const renamed = toCamelCase(input.value.trim().replace(/\s+/g, ' '));
    if (!renamed || renamed.length > 80) {
        alert('Enter a name between 1 and 80 characters.');
        input.focus();
        return;
    }
    if (renamed === original) {
        showParticipants();
        return;
    }
    if (participants.some(name => name.toLowerCase() === renamed.toLowerCase() && name !== original)) {
        alert('That participant name already exists.');
        input.focus();
        return;
    }
    if (!firebaseInitialized || !database) {
        alert('Firebase is not connected. The name was not changed.');
        return;
    }
    input.disabled = true;
    try {
        const eventRef = database.ref('secretSanta');
        // A root transaction atomically updates both identities and keeps every
        // existing box ID, picker and recipient in place.
        let abortReason = '';
        const result = await eventRef.transaction(event => {
            if (!event || !event.metadata || !Array.isArray(event.metadata.participants)) {
                abortReason = 'Current roster was not found.';
                return;
            }
            const names = event.metadata.participants;
            const oldIndex = names.findIndex(n => n.toLowerCase() === original.toLowerCase());
            if (oldIndex < 0) {
                abortReason = 'The participant was changed or removed by another user.';
                return;
            }
            if (names.some((n, i) => i !== oldIndex && n.toLowerCase() === renamed.toLowerCase())) {
                abortReason = 'The new name is already used.';
                return;
            }
            names[oldIndex] = renamed;
            Object.values(event.boxes || {}).forEach(box => {
                if (box && box.picker === original) box.picker = renamed;
                if (box && box.assigned === original) box.assigned = renamed;
            });
            // Maps previously stored browser identities to the renamed name.
            const aliases = event.nameRenames || {};
            for (const key of Object.keys(aliases)) {
                if (aliases[key] === original) aliases[key] = renamed;
            }
            aliases[participantAliasKey(original)] = renamed;
            event.nameRenames = aliases;
            event.metadata.lastUpdated = new Date().toISOString();
            return event;
        }, undefined, false);
        if (!result.committed) throw new Error(abortReason || 'The rename could not be saved.');
        // The event listener will synchronize everyone, including the current admin.
        participants = result.snapshot.val().metadata.participants;
        boxes = result.snapshot.val().boxes || {};
        if (selectedParticipantNames.delete(original)) selectedParticipantNames.add(renamed);
        updateBoxDisplay();
        showParticipants();
    } catch (error) {
        console.error('Participant rename failed:', error);
        alert('Could not rename participant: ' + error.message);
        if (input.isConnected) {
            input.disabled = false;
            input.focus();
        } else showParticipants();
    }
}

// Add a pasted roster in one transaction-like operation, not one save per name.
async function batchAddParticipants(text) {
    if (!isAdmin) return;
    const incoming = String(text || '').split(/[\r\n,]+/)
        .map(name => toCamelCase(name.trim().replace(/\s+/g, ' ')))
        .filter(Boolean);
    const existing = new Set(participants.map(name => name.toLocaleLowerCase()));
    const fresh = [];
    let skipped = 0;
    for (const name of incoming) {
        const key = name.toLocaleLowerCase();
        if (existing.has(key)) { skipped++; continue; }
        existing.add(key);
        fresh.push(name);
    }
    if (!fresh.length) {
        alert('No new names to add. ' + skipped + ' duplicate entr' + (skipped === 1 ? 'y was' : 'ies were') + ' skipped.');
        return;
    }
    const summary = 'Add ' + fresh.length + ' new participant(s)?' +
        (skipped ? '\n\n' + skipped + ' duplicate name(s) will be skipped.' : '') +
        '\n\nAll existing box picks and assignments will be cleared and regenerated ONCE.';
    if (!confirm(summary)) return;
    const button = document.getElementById('batchAddParticipantsBtn');
    if (button) button.disabled = true;
    const previousParticipants = [...participants];
    const previousBoxes = structuredClone(boxes);
    try {
        participants = [...participants, ...fresh];
        TOTAL_BOXES = participants.length;
        initializeAssignments();
        const success = await saveBoxesToFirebase('add-participant', currentUserName, {
            participantNames: fresh, totalParticipants: TOTAL_BOXES, bulk: true
        });
        if (!success) throw new Error('Firebase did not confirm the updated list');
        updateBoxDisplay();
        showParticipants();
        alert(fresh.length + ' participant(s) added.' +
            (skipped ? '\n' + skipped + ' duplicate(s) skipped.' : '') +
            '\nAll box assignments were regenerated.');
    } catch (error) {
        participants = previousParticipants;
        TOTAL_BOXES = participants.length;
        boxes = previousBoxes;
        updateBoxDisplay();
        showParticipants();
        alert('Batch add failed: ' + error.message);
    } finally {
        if (button && button.isConnected) button.disabled = false;
    }
}

// Add a new participant (admin only)
async function addParticipant(newName) {
    if (!isAdmin) return;
    
    // Convert to camel case for consistency
    const formattedName = toCamelCase(newName);
    
    // Check if participant already exists
    if (participants.includes(formattedName)) {
        alert(`Participant "${formattedName}" already exists in the list.`);
        return;
    }
    
    if (!confirm(`Add "${formattedName}" to the participants list?\n\nThis will reinitialize all box assignments and clear existing selections.`)) {
        return;
    }
    
    // Add to participants list
    participants.push(formattedName);
    TOTAL_BOXES = participants.length;
    
    // Reinitialize all assignments
    initializeAssignments();
    
    // Save to Firebase
    await saveBoxesToFirebase('add-participant', currentUserName, {
        participantName: formattedName,
        totalParticipants: participants.length
    });
    
    // Update the display
    updateBoxDisplay();
    
    // Refresh the modal
    showParticipants();
    
    alert(`✅ Participant "${formattedName}" has been added!\n\nAll box assignments have been reinitialized.`);
}

// Remove a participant (admin only)
async function removeParticipant(participantName) {
    if (!isAdmin) return;
    
    // Find the participant
    const index = participants.indexOf(participantName);
    if (index === -1) {
        alert(`Participant "${participantName}" not found.`);
        return;
    }
    
    // Check if they have picked a box
    const details = getParticipantBoxDetails(participantName);
    const warningMessage = details.hasPicked 
        ? `Remove "${participantName}" from the participants list?\n\nThey have already picked box ${details.boxNumber}.\n\nThis will reinitialize all box assignments and clear existing selections.`
        : `Remove "${participantName}" from the participants list?\n\nThis will reinitialize all box assignments and clear existing selections.`;
    
    if (!confirm(warningMessage)) {
        return;
    }
    
    // Remove from participants list
    participants.splice(index, 1);
    TOTAL_BOXES = participants.length;
    
    // Reinitialize all assignments
    initializeAssignments();
    
    // Save to Firebase
    await saveBoxesToFirebase('remove-participant', currentUserName, {
        participantName: participantName,
        totalParticipants: participants.length
    });
    
    // Update the display
    updateBoxDisplay();
    
    // Refresh the modal
    showParticipants();
    
    alert(`✅ Participant "${participantName}" has been removed!\n\nAll box assignments have been reinitialized.`);
}

// Save current state to repository (manual for GitHub Pages - shows instructions)
// This function is kept for backward compatibility but is now deprecated
// The actual Firebase saving is handled in firebase-integration.js
function saveToRepository() {
    // Legacy function - no longer used
    console.log('ℹ️ Legacy saveToRepository called - using Firebase instead');
}

function showLoadingOverlay(message) {
    if (loadingOverlay) {
        loadingOverlay.classList.remove('hidden');
    }
    if (connectionStatus) {
        connectionStatus.textContent = message;
    }
}

function hideLoadingOverlay() {
    if (loadingOverlay) {
        loadingOverlay.classList.add('hidden');
    }
}

// Start the application
(function() {
    console.log('🚀 === SCRIPT LOADED - ATTEMPTING TO START APPLICATION ===');
    
    // Check if required functions exist
    console.log('Checking dependencies:');
    console.log('  - init function exists:', typeof init === 'function');
    console.log('  - participants array exists:', typeof participants !== 'undefined');
    console.log('  - firebase object exists:', typeof firebase !== 'undefined');
    
    try {
        init();
    } catch (error) {
        console.error('❌ CRITICAL ERROR during initialization:', error);
        console.error('Stack trace:', error.stack);
        alert('Application failed to start. Check console for details. Error: ' + error.message);
    }
})();
