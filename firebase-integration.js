// ⚠️ Firebase Configuration & Integration ⚠️
// Configure your Firebase project settings here
// Get your config from: https://console.firebase.google.com/

const FIREBASE_CONFIG = {
    apiKey: "AIzaSyA3bhcPNRA3X7R9Ev5FREyiVnCyqbgic_A",
    authDomain: "secret-santa-9ee11.firebaseapp.com",
    databaseURL: "https://secret-santa-9ee11-default-rtdb.europe-west1.firebasedatabase.app",
    projectId: "secret-santa-9ee11",
    storageBucket: "secret-santa-9ee11.firebasestorage.app",
    messagingSenderId: "335669780114",
    appId: "1:335669780114:web:debf141b61aec8e1b4904b",
    measurementId: "G-TDCV3KCZ2H"
};

// Validate Firebase configuration to prevent deployment with placeholders
const isFirebaseConfigured = !FIREBASE_CONFIG.apiKey.includes('YOUR_') && 
                              !FIREBASE_CONFIG.projectId.includes('YOUR_');

if (!isFirebaseConfigured) {
    console.warn('⚠️ Firebase not configured! Update FIREBASE_CONFIG in firebase-integration.js');
    console.warn('📖 See FIREBASE_SETUP.md for detailed setup instructions');
}

// Firebase state
let database = null;
let auth = null;
let firebaseInitialized = false;
let currentFirebaseUser = null;

/**
 * Initialize Firebase with the provided configuration
 */
function initializeFirebase() {
    // Skip initialization if config has placeholders
    if (!isFirebaseConfigured) {
        console.log('ℹ️ Firebase not configured - running in local mode');
        return;
    }
    
    try {
        if (typeof firebase !== 'undefined' && !firebaseInitialized) {
            firebase.initializeApp(FIREBASE_CONFIG);
            database = firebase.database();
            auth = firebase.auth();
            firebaseInitialized = true;
            console.log('✅ Firebase initialized successfully');
        }
    } catch (error) {
        console.error('❌ Firebase initialization error:', error);
        console.warn('⚠️ Falling back to local storage mode');
    }
}

/**
 * Sign in anonymously to Firebase Authentication
 * This is required for Firebase security rules
 * @returns {Promise<Object|null>} User object or null if failed
 */
async function signInAnonymously() {
    if (!firebaseInitialized || !auth) {
        console.log('ℹ️ Firebase not available, skipping anonymous sign-in');
        return null;
    }
    
    try {
        const userCredential = await auth.signInAnonymously();
        currentFirebaseUser = userCredential.user;
        console.log('✅ Signed in anonymously to Firebase:', currentFirebaseUser.uid);
        return currentFirebaseUser;
    } catch (error) {
        console.error('❌ Error signing in anonymously:', error);
        return null;
    }
}

/**
 * Sign out from Firebase Authentication
 */
async function signOutAnonymously() {
    if (!firebaseInitialized || !auth) {
        return;
    }
    
    try {
        await auth.signOut();
        currentFirebaseUser = null;
        console.log('✅ Signed out from Firebase');
    } catch (error) {
        console.error('❌ Error signing out:', error);
    }
}

/**
 * Load box assignments from Firebase
 * @returns {Promise<Object|null>} Saved boxes or null if not available
 */
async function loadStateFromFirebase() {
    if (!firebaseInitialized || !database) {
        throw new Error('Firebase is unavailable; existing assignments cannot be verified.');
    }
    
    try {
        const snapshot = await database.ref('secretSanta/boxes').once('value');
        const savedBoxes = snapshot.val();
        
        if (savedBoxes && Object.keys(savedBoxes).length > 0) {
            console.log('✅ Loaded box assignments from Firebase');
            return savedBoxes;
        } else {
            console.log('ℹ️ No saved state in Firebase');
            return null;
        }
    } catch (error) {
        console.error('❌ Error loading from Firebase:', error);
        throw error; // A failed read is never equivalent to an empty database.
    }
}

/**
 * Save box assignments to Firebase with merge protection
 * This function first loads the latest state from Firebase, merges local changes,
 * and then saves to prevent overwriting concurrent updates from other users.
 * @param {Object} boxesData - The boxes object to save
 * @param {Array} participantsList - List of participants
 * @param {number} totalBoxes - Total number of boxes
 * @returns {Promise<{success: boolean, mergedBoxes: Object|null}>} Success status and merged boxes
 */
async function saveStateToFirebase(boxesData, participantsList, totalBoxes, actionType = 'state-update') {
    if (!firebaseInitialized || !database) {
        console.log('ℹ️ Firebase not available, skipping save');
        return { success: false, mergedBoxes: null };
    }
    
    try {
        const timestamp = new Date().toISOString();
        
        // First, load the latest state from Firebase to avoid overwriting concurrent updates
        const currentSnapshot = await database.ref('secretSanta/boxes').once('value');
        const currentBoxes = currentSnapshot.val();
        
        // If there's existing data, merge it with our local changes
        // This ensures we don't overwrite boxes that were claimed by others
        let mergedBoxes = boxesData;
        
        // Skip merge protection for admin actions that intentionally clear/modify boxes
        const skipMergeActions = ['admin-remove-box', 'clear-users', 'scramble-boxes', 'upload-boxes', 'add-participant', 'remove-participant'];
        const shouldSkipMerge = skipMergeActions.includes(actionType);
        
        if (shouldSkipMerge) {
            console.log(`ℹ️ Skipping merge protection for admin action: ${actionType}`);
        }
        
        if (currentBoxes && !shouldSkipMerge) {
            mergedBoxes = { ...boxesData };
            
            // For each box in the current Firebase state, check if it has a picker
            // that we don't have locally (concurrent claim by another user)
            for (const boxNum in currentBoxes) {
                if (currentBoxes[boxNum] && currentBoxes[boxNum].picker) {
                    // If Firebase has a picker but our local state doesn't, use Firebase's version
                    if (!boxesData[boxNum] || !boxesData[boxNum].picker) {
                        mergedBoxes[boxNum] = currentBoxes[boxNum];
                        console.log(`⚠️ Merged concurrent claim for box ${boxNum} from Firebase`);
                    }
                }
            }
        }
        
        // Publish boxes and roster together so clients never render an old
        // participant count with a newly resized box grid.
        await database.ref('secretSanta').update({
            boxes: mergedBoxes && Object.keys(mergedBoxes).length ? mergedBoxes : null,
            metadata: {
                totalBoxes: totalBoxes,
                lastUpdated: timestamp,
                participants: participantsList
            }
        });
        
        console.log('✅ State saved to Firebase successfully with merge protection');
        return { success: true, mergedBoxes: mergedBoxes };
    } catch (error) {
        console.error('❌ Error saving to Firebase:', error);
        return { success: false, mergedBoxes: null };
    }
}

/**
 * Log a state change to Firebase
 * @param {string} actionType - Type of action (e.g., 'select-box', 'unselect-box', 'clear-users')
 * @param {string} userName - User who performed the action
 * @param {Object} details - Additional details about the action
 * 
 * Note: In production, consider adding:
 * - Rate limiting to prevent log spam
 * - Log size limits or automatic cleanup
 * - Validation of action types
 * - Timestamp-based indexing for queries
 */
async function logStateChangeToFirebase(actionType, userName, details = {}) {
    if (!firebaseInitialized || !database) {
        return;
    }
    
    try {
        const logEntry = {
            timestamp: new Date().toISOString(),
            action: actionType,
            user: userName,
            details: details
        };
        
        // Push log entry to Firebase (creates unique key)
        // TODO: Add rate limiting and log rotation for production
        await database.ref('secretSanta/logs').push(logEntry);
        
        console.log(`📝 Logged action: ${actionType} by ${userName}`);
    } catch (error) {
        console.error('❌ Error logging to Firebase:', error);
    }
}

/**
 * Load a single box from Firebase
 * @param {number} boxNumber - The box number to load
 * @returns {Promise<Object|null>} Box data or null if not available
 */
async function loadSingleBoxFromFirebase(boxNumber) {
    if (!firebaseInitialized || !database) {
        console.log('ℹ️ Firebase not available');
        return null;
    }
    
    try {
        const snapshot = await database.ref(`secretSanta/boxes/${boxNumber}`).once('value');
        const boxData = snapshot.val();
        
        if (boxData) {
            console.log(`✅ Loaded box ${boxNumber} from Firebase`);
            return boxData;
        } else {
            console.log(`ℹ️ No data for box ${boxNumber} in Firebase`);
            return null;
        }
    } catch (error) {
        console.error(`❌ Error loading box ${boxNumber} from Firebase:`, error);
        return null;
    }
}

/**
 * Determine whether every unpicked participant can still claim one unclaimed
 * box without self-gifting. This is a bipartite matching check; it does not
 * modify recipients, numbered boxes, or previous picks.
 */
function hasValidRemainingAssignment(boxesData, participantNames) {
    if (!Array.isArray(participantNames) || !boxesData || typeof boxesData !== 'object') return false;
    const names = participantNames;
    if (new Set(names).size !== names.length) return false;
    const entries = Object.entries(boxesData);
    if (entries.length !== names.length) return false;
    const participantsSet = new Set(names);
    const assignedNames = new Set();
    const pickedNames = new Set();
    const freeBoxes = [];

    for (const [id, box] of entries) {
        if (!box || !participantsSet.has(box.assigned) || assignedNames.has(box.assigned)) return false;
        assignedNames.add(box.assigned);
        if (box.picker) {
            if (!participantsSet.has(box.picker) ||
                pickedNames.has(box.picker) || box.picker === box.assigned) return false;
            pickedNames.add(box.picker);
        } else {
            freeBoxes.push(id);
        }
    }
    const remaining = names.filter(name => !pickedNames.has(name));
    if (remaining.length !== freeBoxes.length) return false;

    // Standard augmenting-path bipartite matching: O(n * n^2), easily small
    // enough for a Secret Santa group. No recipient information is exposed.
    const matchByBox = new Map();
    function assign(name, visited) {
        for (const id of freeBoxes) {
            if (boxesData[id].assigned === name || visited.has(id)) continue;
            visited.add(id);
            const current = matchByBox.get(id);
            if (current === undefined || assign(current, visited)) {
                matchByBox.set(id, name);
                return true;
            }
        }
        return false;
    }
    for (const name of remaining) {
        if (!assign(name, new Set())) return false;
    }
    return true;
}

/**
 * A box can be shown as available only if picking it leaves a valid
 * matching for every other participant. The server transaction repeats
 * the exact check against the latest event state before accepting a claim.
 */
function canParticipantClaimBox(boxNumber, userName, boxesData, participantNames) {
    if (!Array.isArray(participantNames) || !participantNames.includes(userName)) return false;
    const box = boxesData?.[boxNumber];
    if (!box || box.picker || box.assigned === userName) return false;
    if (Object.values(boxesData).some(other => other?.picker === userName)) return false;
    // Validate the current event before considering a hypothetical pick.
    if (!hasValidRemainingAssignment(boxesData, participantNames)) return false;
    const next = { ...boxesData, [boxNumber]: { ...box, picker: userName } };
    return hasValidRemainingAssignment(next, participantNames);
}

/**
 * Claim against the entire event in one Firebase transaction. Unlike a
 * per-box transaction, this prevents both double-picking and an impossible
 * last-person assignment even when two browsers click simultaneously.
 */
async function claimBoxAtomic(boxNumber, userName) {
    if (!firebaseInitialized || !database) {
        return { success: false, message: 'Firebase not available' };
    }
    try {
        const ref = database.ref('secretSanta');
        let rejection = 'This box is unavailable. Please select another box.';
        const result = await ref.transaction(event => {
            if (!event || !event.boxes || !Array.isArray(event.metadata?.participants)) {
                rejection = 'Event data is incomplete. Please contact the organizer.';
                return; // Abort.
            }
            if (!canParticipantClaimBox(boxNumber, userName, event.boxes, event.metadata.participants)) {
                rejection = 'This box is unavailable. Please select another box.';
                return;
            }
            event.boxes[boxNumber].picker = userName;
            return event;
        }, undefined, false);

        if (!result.committed) return { success: false, message: rejection };
        const assigned = result.snapshot.val()?.boxes?.[boxNumber]?.assigned;
        if (!assigned) return { success: false, message: 'Claim was not verified. Please refresh.' };
        return { success: true, message: 'Box claimed successfully', assigned };
    } catch (error) {
        console.error('Error claiming box atomically:', error);
        return { success: false, message: 'Error claiming box. Please try again.' };
    }
}

/**
 * Subscribe to the entire event state (roster + boxes), not boxes alone.
 * A single Firebase listener also observes removals, including an empty event.
 * @param {Function} onStateUpdate - receives { boxes, metadata } or null
 * @returns {boolean} True if listener was attached
 */
function setupFirebaseListeners(onStateUpdate) {
    if (!firebaseInitialized || !database) {
        console.warn('Firebase unavailable: live event updates disabled');
        return false;
    }

    try {
        // Never leave two listeners running after changing names or reconnecting.
        disconnectFirebase();
        const ref = database.ref('secretSanta');
        const receive = snapshot => {
            if (onStateUpdate) onStateUpdate(snapshot.val());
        };
        const failure = error => {
            console.error('Firebase live event subscription failed:', error);
            if (onStateUpdate) onStateUpdate(null, error);
        };
        ref.on('value', receive, failure);
        firebaseEventListener = { ref, receive };
        console.log('Live event state listener attached');
        return true;
    } catch (error) {
        console.error('Unable to set up Firebase listeners', error);
        return false;
    }
}

/**
 * Clear the entire Firebase database
 * This removes all data from the secretSanta path
 * @returns {Promise<boolean>} Success status
 */
async function clearFirebaseDatabase() {
    if (!firebaseInitialized || !database) {
        console.log('ℹ️ Firebase not available, skipping database clear');
        return false;
    }
    
    try {
        // Remove all data from the secretSanta path
        await database.ref('secretSanta').remove();
        console.log('✅ Firebase database cleared successfully');
        return true;
    } catch (error) {
        console.error('❌ Error clearing Firebase database:', error);
        throw error;
    }
}

// Keep the precise callback so sign-out does not disrupt other listeners.
let firebaseEventListener = null;

/**
 * Disconnect the current Firebase event listener.
 */
function disconnectFirebase() {
    if (firebaseEventListener) {
        firebaseEventListener.ref.off('value', firebaseEventListener.receive);
        firebaseEventListener = null;
        console.log('Firebase live event listener removed');
    }
}
