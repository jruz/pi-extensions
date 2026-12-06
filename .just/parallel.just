parallel +RECIPES:
    #!/usr/bin/env nu
    let runs = ([{{ RECIPES }}] | par-each {|recipe|
        ^just $recipe o+e>| complete | insert recipe $recipe })
    $runs | each {|run|
        let status = if $run.exit_code == 0 { "PASS" } else { "FAIL" }
        print $"($status) ($run.recipe)"
        if $run.exit_code != 0 { print $run.stdout }
    }
    if ($runs | any {|run| $run.exit_code != 0 }) { exit 1 }
